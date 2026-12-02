// GAW deadlines: the ones stored in gaw_deadlines (registration updates, encumbrance notices,
// GAW requests) and the ones that follow from the waqf's own dates (certificate expiry,
// distribution deadline, beneficiary re-verification, asset valuation, evidence renewal).
import type { createClient } from "@/lib/supabase/server";
import { RULES } from "@/lib/compliance/rules";

type Db = Awaited<ReturnType<typeof createClient>>;

export type StoredDeadline = {
  id: string; kind: string; rule_code: string; title: string; changes: string[]; request_ref: string | null;
  opened_on: string; due_date: string; status: string; filed_on: string | null; filing_ref: string | null;
  notes: string | null; cancelled_reason: string | null;
};
export type DateItem = { key: string; rule: string; title: string; due: string | null; detail: string; href: string; done?: boolean };

const DAY = 86_400_000;
const d = (iso: string) => new Date(iso.slice(0, 10) + "T00:00:00Z").getTime();
const ymd = (ms: number) => new Date(ms).toISOString().slice(0, 10);
export const riyadhToday = (nowMs: number) => ymd(nowMs + 3 * 3600_000);

// Working days (Sunday–Thursday, not official holidays) from today to a date: negative when it has passed
export function workingDaysLeft(today: string, due: string, holidays: ReadonlySet<string> = new Set()) {
  const [a, b, sign] = d(due) >= d(today) ? [d(today), d(due), 1] : [d(due), d(today), -1];
  let n = 0;
  for (let t = a + DAY; t <= b; t += DAY) if (new Date(t).getUTCDay() <= 4 && !holidays.has(ymd(t))) n++;
  return n * sign;
}

// Official holidays entered by Masheed (migration 35); empty before it runs
export async function loadHolidays(db: Db): Promise<Set<string>> {
  const { data } = await db.from("official_holidays").select("day");
  return new Set((data || []).map((h: { day: string }) => h.day));
}

export async function loadStoredDeadlines(db: Db, waqfId: string) {
  const { data, error } = await db.from("gaw_deadlines")
    .select("id, kind, rule_code, title, changes, request_ref, opened_on, due_date, status, filed_on, filing_ref, notes, cancelled_reason")
    .eq("waqf_id", waqfId).order("due_date");
  return { rows: (data || []) as StoredDeadline[], missingTable: !!error };
}

// Dates that follow from the waqf's records; due is null when the date it runs from was never recorded. Nothing here is stored; it is worked out on each view.
export async function loadDateItems(db: Db, waqfId: string, nowMs: number): Promise<DateItem[]> {
  const today = riyadhToday(nowMs);
  const t = d(today);
  const [{ data: waqf }, { data: bens }, { data: assets }, { data: dists }, { data: evidence }] = await Promise.all([
    db.from("waqfs").select("gaw_certificate_expires, fiscal_year_end_month, distribution_months").eq("id", waqfId).single(),
    db.from("beneficiaries").select("verified_at").eq("waqf_id", waqfId).eq("status", "active").gt("shares_owned", 0),
    db.from("assets").select("id, name, status, valuation_date").eq("waqf_id", waqfId).neq("status", "sold"),
    db.from("distributions").select("distribution_date, status").eq("waqf_id", waqfId).eq("status", "completed").gte("distribution_date", ymd(t - 800 * DAY)),
    db.from("compliance_evidence").select("rule_code, title, evidence_date, valid_until").eq("waqf_id", waqfId).eq("status", "active"),
  ]);
  const items: DateItem[] = [];

  items.push({
    key: "cert", rule: "R02", title: "تجديد شهادة تسجيل الوقف", due: waqf?.gaw_certificate_expires || null,
    detail: waqf?.gaw_certificate_expires ? "تاريخ انتهاء الشهادة كما في ملف الوقف." : "أدخل تاريخ انتهاء الشهادة في ملف الوقف.",
    href: "/dashboard/settings",
  });

  // Next distribution deadline: the first financial year whose deadline has not passed
  const endMonth = waqf?.fiscal_year_end_month || 12, after = waqf?.distribution_months || 3;
  const nowYear = new Date(t).getUTCFullYear();
  for (let y = nowYear - 1; y <= nowYear + 1; y++) {
    const start = Date.UTC(y - 1, endMonth, 1), end = Date.UTC(y, endMonth, 0), deadline = Date.UTC(y, endMonth + after, 0);
    if (deadline < t) continue;
    const done = end < t && (dists || []).some((x) => x.distribution_date && d(x.distribution_date) >= start && d(x.distribution_date) <= deadline);
    items.push({ key: "dist", rule: "R08", title: `توزيع ريع السنة المالية ${y}`, due: ymd(deadline), detail: `خلال ${after} أشهر من نهاية السنة المالية (${ymd(end)}).`, href: "/dashboard/finance/distributions", done });
    break;
  }

  const list = bens || [];
  const never = list.filter((b) => !b.verified_at).length;
  if (never) items.push({ key: "ver-none", rule: "R11", title: `التحقق من بيانات ${never} مستفيد لم يُتحقق منهم`, due: null, detail: "لا تاريخ تحقق مسجل لهم.", href: "/dashboard/beneficiary" });
  const dues = list.filter((b) => b.verified_at).map((b) => d(b.verified_at!) + 365 * DAY).sort((a, b) => a - b);
  if (dues.length) {
    const first = dues[0];
    const sameMonth = dues.filter((x) => x <= first + 30 * DAY).length;
    items.push({ key: "ver", rule: "R11", title: `إعادة التحقق من بيانات ${sameMonth} مستفيد`, due: ymd(first), detail: "كل 12 شهراً من آخر تحقق؛ هذا أقربها.", href: "/dashboard/beneficiary" });
  }

  for (const a of assets || []) {
    items.push({
      key: `val-${a.id}`, rule: "G05", title: `تقييم الأصل: ${a.name}`, due: a.valuation_date ? ymd(d(a.valuation_date) + 365 * DAY) : null,
      detail: a.valuation_date ? `آخر تقييم ${a.valuation_date}.` : "لا تقييم مسجل.", href: `/dashboard/assets/${a.id}`,
    });
  }

  // Evidence with a life: the latest item per rule, renewed before it lapses
  for (const r of RULES.filter((x) => x.basis === "evidence")) {
    const ev = (evidence || []).filter((e) => e.rule_code === r.code);
    if (!ev.length) continue;
    const lapse = (e: { evidence_date: string; valid_until: string | null }) =>
      Math.min(e.valid_until ? d(e.valid_until) : Infinity, r.freshMonths ? d(e.evidence_date) + r.freshMonths * 30.5 * DAY : Infinity);
    const best = ev.map(lapse).sort((a, b) => b - a)[0];
    if (!Number.isFinite(best)) continue;
    items.push({ key: `ev-${r.code}`, rule: r.code, title: `تجديد دليل: ${r.title}`, due: ymd(best), detail: "بعد هذا التاريخ يُعدّ الدليل الحالي منتهياً.", href: `/dashboard/compliance/rules?rule=${r.code}#evidence` });
  }

  return items.sort((a, b) => (a.due ?? "0000").localeCompare(b.due ?? "0000"));
}
