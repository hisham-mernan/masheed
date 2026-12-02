import { timingSafeEqual } from "node:crypto";
import { NextResponse, type NextRequest } from "next/server";
import { createAdminClient } from "@/lib/supabase/admin";
import { claimSend, emailEnabled, emailsOf, finishSend, layout, sendEmail, systemLink } from "@/lib/email";
import { loadHolidays, riyadhToday, workingDaysLeft } from "@/lib/deadlines";

// Daily reminders (Vercel Cron, 05:00 UTC = 08:00 Riyadh). Vercel sends
// "Authorization: Bearer <CRON_SECRET>". For each waqf, one email to its admins lists the
// GAW deadlines and beneficiary requests that newly reached a stage today:
//   due_soon (2–5 working days left), due_tomorrow (1 or less), overdue.
// Each item is reminded once per stage (email_log), so a re-run sends nothing new.
export const dynamic = "force-dynamic";

type Item = { kind: "gaw_deadline" | "beneficiary_request_due"; id: string; waqf: string; title: string; due: string; stage: string };

const STAGE_AR: Record<string, string> = { due_soon: "يحل قريباً", due_tomorrow: "يحل غداً أو اليوم", overdue: "متأخر" };

function stageOf(today: string, due: string, hol: Set<string>) {
  if (due < today) return "overdue";
  const left = workingDaysLeft(today, due, hol);
  if (left <= 1) return "due_tomorrow";
  if (left <= 5) return "due_soon";
  return null;
}

export async function GET(request: NextRequest) {
  const secret = process.env.CRON_SECRET;
  if (!secret) return NextResponse.json({ error: "not configured" }, { status: 503 });
  const got = Buffer.from(request.headers.get("authorization") || "");
  const want = Buffer.from(`Bearer ${secret}`);
  if (got.length !== want.length || !timingSafeEqual(got, want)) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  if (!emailEnabled()) return NextResponse.json({ ok: true, skipped: "email not configured" });

  const db = createAdminClient();
  const today = riyadhToday(Date.now());
  const hol = await loadHolidays(db);
  const [{ data: deadlines }, { data: requests }] = await Promise.all([
    db.from("gaw_deadlines").select("id, waqf_id, title, due_date").eq("status", "open"),
    db.from("beneficiary_requests").select("id, waqf_id, subject, due_date").eq("status", "open"),
  ]);

  const candidates: Item[] = [
    ...(deadlines || []).map((x) => ({ kind: "gaw_deadline" as const, id: x.id, waqf: x.waqf_id, title: x.title, due: x.due_date, stage: stageOf(today, x.due_date, hol) || "" })),
    // Beneficiary requests: only the day before and once overdue
    ...(requests || []).map((x) => ({ kind: "beneficiary_request_due" as const, id: x.id, waqf: x.waqf_id, title: `طلب مستفيد: ${x.subject}`, due: x.due_date, stage: stageOf(today, x.due_date, hol) || "" }))
      .filter((x) => x.stage === "due_tomorrow" || x.stage === "overdue"),
  ].filter((x) => x.stage);

  // Claim each item's stage first; only newly claimed items go into today's email
  const fresh: Item[] = [];
  for (const it of candidates) {
    if (await claimSend(db, { waqf_id: it.waqf, kind: it.kind, ref_id: it.id, stage: it.stage })) fresh.push(it);
  }

  const byWaqf = new Map<string, Item[]>();
  for (const it of fresh) byWaqf.set(it.waqf, [...(byWaqf.get(it.waqf) || []), it]);

  let emails = 0;
  for (const [waqfId, items] of byWaqf) {
    const { data: admins } = await db.from("profiles").select("id").eq("waqf_id", waqfId).eq("role", "admin");
    const to = await emailsOf(db, (admins || []).map((a) => a.id));
    const { data: waqf } = await db.from("waqfs").select("name").eq("id", waqfId).single();
    const lines = items
      .sort((a, b) => a.due.localeCompare(b.due))
      .map((it) => `${STAGE_AR[it.stage]}: ${it.title} — آخر موعد ${it.due}`);
    const gaw = items.some((it) => it.kind === "gaw_deadline");
    const { html, text } = layout(`مواعيد تحتاج انتباهك في ${waqf?.name || "الوقف"}`, [
      ...lines,
      "التفاصيل والإجراء في النظام بعد تسجيل الدخول.",
    ], { label: gaw ? "فتح مواعيد الهيئة" : "فتح طلبات المستفيدين", href: systemLink(gaw ? "/dashboard/deadlines" : "/dashboard/beneficiary/requests") });
    const status = await sendEmail(to, `تذكير: ${items.length} موعد يحتاج انتباهك`, html, text);
    for (const it of items) await finishSend(db, { kind: it.kind, ref_id: it.id, stage: it.stage }, status, to.length);
    if (status === "sent") emails += to.length;
  }

  return NextResponse.json({ ok: true, items: fresh.length, waqfs: byWaqf.size, emails });
}
