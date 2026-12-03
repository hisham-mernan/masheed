// Evaluates the Rulebook's rules against one waqf's records and evidence, and computes
// the two scores. Pure: the caller loads the data (see load.ts), so this can be tested alone.

import { CRITICAL_CAP, RULES, WEIGHT, type Rule } from "./rules";

export type Status = "met" | "partial" | "expired" | "missing" | "failed" | "na";
export type Evidence = { id: string; rule_code: string; kind: string; title: string; reference: string | null; evidence_date: string; valid_until: string | null; document_id: string | null };
export type Result = { rule: Rule; status: Status; value: number; note: string; evidence: Evidence[] };

export type ComplianceData = {
  holidays?: string[];          // official holidays (YYYY-MM-DD), skipped when counting working days
  // Completed distributions with what was paid to each purpose (migration 38 keeps the purpose at payout time)
  payoutSplits?: { date: string; total: number; byPurpose: Record<string, number> }[];
  // The report filing register (migration 40): approved statements and budgets, the auditor and the GAW filing
  filings?: Filing[];
  waqf: { size_tier: string | null; type: string | null; deed_date: string | null; gaw_registered_at: string | null; gaw_certificate_expires: string | null; total_shares: number | null; fiscal_year_end_month: number | null; distribution_months: number | null; board_meetings_per_year?: number | null };
  purposes: { name: string; share_pct: number | null }[];
  conditions: { id: string; clause_no: number }[];
  amendments: { id: string; decided_by: string; court_ref: string | null }[];
  conditionLog: { condition_id: string; fiscal_year: number; applied: boolean; reason: string | null; amendment_id: string | null }[];
  nazirs: { national_id: string | null; saudi_resident: boolean; appointment_ref: string | null; appointment_court: string | null }[];
  accounts: { purpose: string }[];
  assets: { id: string; status: string; category: string; created_at: string; deed_number: string | null; gaw_asset_ref: string | null; valuation_date: string | null; asset_class: string | null; encumbrance: string | null; encumbrance_court_ref: string | null }[];
  beneficiaries: { id: string; national_id: string | null; nationality: string | null; birth_date: string | null; address: string | null; iban: string | null; verified_at: string | null; beneficiary_class: string | null; shares_owned: number | null }[];
  transactions: { type: string; is_yield: boolean | null; amount: number; transaction_date: string | null; bank_account_id: string | null; asset_id: string | null }[];
  distributions: { distribution_date: string | null; status: string }[];
  contracts: { related_party: boolean; disclosed_to_gaw_at: string | null }[];
  investments: number;
  decisions: { reason: string | null; impact_analysis: string | null }[];
  evidence: Evidence[];
  deadlines: Deadline[];
  unpaidPayouts: { beneficiary_id: string; created_at: string }[];
  benRequests: { status: string; due_date: string; responded_at: string | null; created_at: string }[];
  portalUsers: number;
  statements: { published_at: string }[];
  board: { id: string; is_board: boolean; independent: boolean }[];
  meetings: { meeting_date: string; status: string; attended: boolean }[];
  followUps: { decided_at: string | null; due_date: string | null; implemented_on: string | null; reviewed_on: string | null }[];
  declarations: { member_id: string; declared_on: string }[];
  revivalPlans: { asset_id: string; target_date: string }[];
};
export type Filing = { kind: string; fiscal_year: number; approved_on: string; approved_by: string; auditor_license: string | null; filed_on: string | null; gaw_reference: string | null };
export type Deadline = { kind: string; status: string; opened_on: string; due_date: string; filed_on: string | null; source_id: string | null };

const DAY = 86_400_000;
const d = (iso: string) => new Date(iso.slice(0, 10) + "T00:00:00Z").getTime();
const ymd = (ms: number) => new Date(ms).toISOString().slice(0, 10);

// Working days (Sunday–Thursday, not official holidays) after one date up to and including another
function workingDays(from: string, to: string, holidays: string[] = []) {
  const off = new Set(holidays);
  let n = 0;
  for (let t = d(from) + DAY; t <= d(to); t += DAY) if (new Date(t).getUTCDay() <= 4 && !off.has(ymd(t))) n++;
  return n;
}

// The financial year: ends on the last day of month M. Returns the latest year whose end
// (plus `after` months, when given) has passed, as {label, start, end, deadline} in ms.
export function closedFiscalYear(t: number, endMonth: number, afterMonths = 0) {
  const now = new Date(t);
  for (let y = now.getUTCFullYear(); y > now.getUTCFullYear() - 3; y--) {
    const end = Date.UTC(y, endMonth, 0);                     // day 0 of the next month = last day of endMonth
    const deadline = Date.UTC(y, endMonth + afterMonths, 0);
    if ((afterMonths ? deadline : end) < t) return { label: y, start: Date.UTC(y - 1, endMonth, 1), end, deadline };
  }
  const y = now.getUTCFullYear() - 3;
  return { label: y, start: Date.UTC(y - 1, endMonth, 1), end: Date.UTC(y, endMonth, 0), deadline: Date.UTC(y, endMonth + afterMonths, 0) };
}

// A share-of-items rule: all pass → met, none → failed, some → partial
function share(passing: number, total: number, what: string, emptyNote: string): Omit<Result, "rule" | "evidence"> {
  if (total === 0) return { status: "na", value: 0, note: emptyNote };
  const v = passing / total;
  return { status: v === 1 ? "met" : v === 0 ? "failed" : "partial", value: v, note: `${passing} من ${total} ${what}` };
}

export function evaluate(data: ComplianceData, nowMs: number): { results: Result[]; regulatory: number | null; capped: boolean; maturity: number | null; byPrinciple: Record<string, number | null>; tierKnown: boolean } {
  const today = ymd(nowMs + 3 * 3600_000);
  const t = d(today);
  const tier = data.waqf.size_tier;
  const tierKnown = !!tier;

  const applies = (r: Rule): boolean => {
    switch (r.scope) {
      case "all": return true;
      case "large_medium": return !tier || tier === "large" || tier === "medium";
      case "small_direct": return tier === "small" || tier === "direct_use";
      case "large": return !tier || tier === "large";
      case "family_or_large": return data.waqf.type === "ahli" || !tier || tier === "large";
      case "sole_nazir": return data.nazirs.length === 1;
      case "has_investments": return data.investments > 0;
      case "fundraising": return data.accounts.some((a) => a.purpose === "fundraising");
      case "has_products": return false;
      case "encumbered": return data.assets.some((a) => a.encumbrance && a.encumbrance !== "none");
    }
  };

  const liveAssets = data.assets.filter((a) => a.status !== "sold");
  const yieldIncome = (from: number, to: number) => data.transactions
    .filter((x) => x.type === "income" && x.is_yield !== false && x.transaction_date && d(x.transaction_date) >= from && d(x.transaction_date) <= to)
    .reduce((s, x) => s + Number(x.amount || 0), 0);

  // A deadline is late when filed after its date, or still open after it
  const isLate = (x: Deadline) => (x.status === "filed" ? !!x.filed_on && d(x.filed_on) > d(x.due_date) : x.status === "open" && d(x.due_date) < t);
  const recent = (kind: string, days: number) => data.deadlines.filter((x) => x.kind === kind && x.status !== "cancelled" && (x.status === "open" || d(x.opened_on) >= t - days * DAY));

  // The latest register record of a kind whose date (picked by `on`) falls in the last 15 months
  const filed = (kind: string, on: (x: Filing) => string | null) =>
    (data.filings || []).filter((x) => x.kind === kind && on(x) && d(on(x)!) >= t - 15 * 30.5 * DAY && d(on(x)!) <= t)
      .sort((a, b) => b.fiscal_year - a.fiscal_year)[0];

  // Evidence rules the system can also judge from its own records; returns null to fall back to evidence
  const checked: Record<string, () => Omit<Result, "rule" | "evidence"> | null> = {
    G06: () => {
      // 10% of yield is kept for maintenance before distributing (migration 39): over the records loaded
      // (three years), distributions should not pass 90% of the yield recorded
      const income = yieldIncome(0, t);
      if (income <= 0) return null;
      const paid = data.transactions.filter((x) => x.type === "distribution" && x.transaction_date && d(x.transaction_date) <= t).reduce((s, x) => s + Number(x.amount || 0), 0);
      const reserve = income * 0.1;
      const kept = Math.max(0, Math.min(reserve, income - paid));
      const v = Math.round((kept / reserve) * 100) / 100;
      const fmt = (n: number) => Math.round(n).toLocaleString("en-US");
      return v >= 1
        ? { status: "met", value: 1, note: `يُحتجز 10% من الريع للصيانة قبل التوزيع: ${fmt(reserve)} ر.س من ريع ثلاث سنوات.` }
        : { status: v > 0 ? "partial" : "failed", value: v, note: `وُزّع أكثر من 90% من ريع ثلاث سنوات؛ المحتجز للصيانة ${fmt(kept)} من ${fmt(reserve)} ر.س. التوزيعات القادمة تحتجز 10% تلقائياً.` };
    },
    G10: () => {
      // Documented board meetings with attendance in the last 12 months, against the waqf's adopted number
      const held = data.meetings.filter((m) => m.status === "documented" && m.attended && d(m.meeting_date) >= t - 365 * DAY && d(m.meeting_date) <= t).length;
      if (!data.board.length && !held) return null;
      const need = data.waqf.board_meetings_per_year || 4;
      const v = Math.min(1, held / need);
      return { status: v >= 1 ? "met" : v > 0 ? "partial" : "failed", value: v, note: `${held} من ${need} اجتماعات موثقة بحضور مسجل خلال 12 شهراً.` };
    },
    G11: () => {
      const board = data.board.filter((m) => m.is_board);
      if (!board.length) return null;
      const ind = board.filter((m) => m.independent).length;
      return ind ? { status: "met", value: 1, note: `${ind} عضو مستقل من ${board.length} في المجلس.` } : { status: "failed", value: 0, note: `لا عضو مستقل بين ${board.length} أعضاء المجلس.` };
    },
    G14: () => {
      const due = data.followUps.filter((x) => x.due_date && d(x.due_date) <= t && (!x.decided_at || d(x.decided_at.slice(0, 10)) >= t - 15 * 30.5 * DAY));
      if (!due.length) return null;
      const ok = due.filter((x) => x.implemented_on && d(x.implemented_on) <= d(x.due_date!) && x.reviewed_on).length;
      const r = share(ok, due.length, "", "");
      return { ...r, note: `${ok} من ${due.length} قرار حلّ موعده نُفّذ في وقته ورُوجع بعد التنفيذ.` };
    },
    G15: () => (data.board.some((m) => !m.is_board) ? { status: "met", value: 1, note: `${data.board.filter((m) => !m.is_board).length} عضو في لجان قائمة.` } : null),
    G17: () => {
      if (!data.board.length) return null;
      const declared = data.board.filter((m) => data.declarations.some((x) => x.member_id === m.id && d(x.declared_on) >= t - 15 * 30.5 * DAY)).length;
      const r = share(declared, data.board.length, "", "");
      return { ...r, note: `${declared} من ${data.board.length} عضو قدّم إقرار تعارض المصالح خلال 15 شهراً. السياسة نفسها تُسجَّل دليلاً.` };
    },
    // The report filing register: a record from the last 15 months meets the rule; otherwise evidence decides
    R18: () => {
      const f = filed("budget", (x) => x.approved_on);
      return f ? { status: "met", value: 1, note: `اعتُمدت ميزانية سنة ${f.fiscal_year} بتاريخ ${f.approved_on} (${f.approved_by}).` } : null;
    },
    R19: () => {
      const f = filed("financial_statements", (x) => (x.auditor_license ? x.approved_on : null));
      return f ? { status: "met", value: 1, note: `قوائم سنة ${f.fiscal_year} مدققة من مراجع مرخص (ترخيص ${f.auditor_license}).` } : null;
    },
    R20: () => {
      const f = filed("financial_statements", (x) => x.approved_on);
      return f ? { status: "met", value: 1, note: `اعتُمدت قوائم سنة ${f.fiscal_year} بتاريخ ${f.approved_on} (${f.approved_by}).` } : null;
    },
    R21: () => {
      const f = filed("financial_statements", (x) => x.filed_on);
      return f ? { status: "met", value: 1, note: `أُودعت قوائم سنة ${f.fiscal_year} لدى الهيئة بتاريخ ${f.filed_on}، المرجع ${f.gaw_reference}.` } : null;
    },
    R12: () => {
      // Requests in the last 12 months (and any still open), against the waqf's adopted reply period
      const reqs = data.benRequests.filter((x) => x.status === "open" || d(x.created_at) >= t - 365 * DAY);
      const answeredDay = (x: { responded_at: string | null }) => (x.responded_at ? d(ymd(Date.parse(x.responded_at) + 3 * 3600_000)) : null);
      const late = reqs.filter((x) => (x.status === "open" ? d(x.due_date) < t : (answeredDay(x) ?? 0) > d(x.due_date))).length;
      if (reqs.length) {
        const r = share(reqs.length - late, reqs.length, "", "");
        return { ...r, note: late ? `${late} من ${reqs.length} طلب للمستفيدين خلال 12 شهراً تجاوز مدة الرد المعتمدة.` : `رُدّ على ${reqs.length} طلب للمستفيدين في المدة المعتمدة، عبر بوابة المستفيد.` };
      }
      if (data.portalUsers > 0) return { status: "met", value: 1, note: `بوابة المستفيد مفعّلة لـ ${data.portalUsers} مستفيد، ولا طلبات خلال 12 شهراً.` };
      return null;
    },
    R13: () => {
      const recent = data.statements.filter((x) => d(x.published_at.slice(0, 10)) >= t - 15 * 30.5 * DAY);
      return recent.length ? { status: "met", value: 1, note: `نُشرت قائمة للمستفيدين في بوابتهم بتاريخ ${recent[0].published_at.slice(0, 10)}.` } : null;
    },
    R29: () => {
      const reqs = recent("gaw_request", 365);
      const overdue = reqs.filter((x) => x.status === "open" && d(x.due_date) < t).length;
      if (overdue) return { status: "failed", value: 0, note: `${overdue} طلب من الهيئة تجاوز موعد الرد ولم يُرد عليه.` };
      const late = reqs.filter(isLate).length;
      if (late) return { status: "partial", value: (reqs.length - late) / reqs.length, note: `${late} من ${reqs.length} طلب من الهيئة خلال 12 شهراً رُدّ عليه بعد موعده.` };
      const answered = reqs.filter((x) => x.status === "filed" && x.filed_on && d(x.filed_on) >= t - 6 * 30.5 * DAY);
      if (answered.length) return { status: "met", value: 1, note: `رُدّ على ${answered.length} طلب من الهيئة في موعده خلال 6 أشهر، ولا طلب متأخر.` };
      return null;
    },
  };

  const auto: Record<string, () => Omit<Result, "rule" | "evidence">> = {
    R01: () => {
      const { deed_date, gaw_registered_at } = data.waqf;
      if (!deed_date || !gaw_registered_at) return { status: "missing", value: 0, note: "أدخل تاريخ الصك وتاريخ التسجيل في ملف الوقف." };
      const n = workingDays(deed_date, gaw_registered_at, data.holidays);
      return n <= 30 ? { status: "met", value: 1, note: `سُجّل بعد ${n} يوم عمل من الصك.` } : { status: "failed", value: 0, note: `سُجّل بعد ${n} يوم عمل من الصك، والمهلة 30.` };
    },
    R02: () => {
      const exp = data.waqf.gaw_certificate_expires;
      if (!exp) return { status: "missing", value: 0, note: "أدخل تاريخ انتهاء شهادة التسجيل." };
      const left = Math.round((d(exp) - t) / DAY);
      if (left < 0) return { status: "expired", value: 0, note: `انتهت الشهادة منذ ${-left} يوماً.` };
      const updates = recent("registration_update", 365);
      const late = updates.filter(isLate).length;
      const cert = `الشهادة سارية، تنتهي بعد ${left} يوماً.`;
      if (!updates.length) return { status: "met", value: 1, note: `${cert} لا تحديثات مستحقة للهيئة خلال 12 شهراً.` };
      if (!late) return { status: "met", value: 1, note: `${cert} ${updates.length} تحديث للهيئة في موعده أو لم يحل موعده.` };
      // The certificate counts as one item, each update as another
      const v = (1 + updates.length - late) / (1 + updates.length);
      return { status: "partial", value: v, note: `${cert} ${late} من ${updates.length} تحديث للهيئة تجاوز مهلة 15 يوم عمل.` };
    },
    R03: () => share(liveAssets.filter((a) => a.deed_number && a.gaw_asset_ref).length, liveAssets.length, "أصل لها رقم صك وتسجيل لدى الهيئة.", "لا أصول مسجلة."),
    R04: () => data.accounts.length ? { status: "met", value: 1, note: `${data.accounts.length} حساب قائم باسم الوقف.` } : { status: "missing", value: 0, note: "لا يوجد حساب بنكي مسجل في ملف الوقف." },
    R05: () => {
      const recent = data.transactions.filter((x) => x.transaction_date && d(x.transaction_date) >= t - 365 * DAY);
      return share(recent.filter((x) => x.bank_account_id).length, recent.length, "معاملة في آخر 12 شهراً مرتبطة بحساب للوقف.", "لا معاملات في آخر 12 شهراً.");
    },
    R07: () => {
      // Payable: an IBAN to pay into, and nothing allocated to them left untransferred for over 30 days
      const stale = new Set(data.unpaidPayouts.filter((p) => d(p.created_at) < t - 30 * DAY).map((p) => p.beneficiary_id));
      const ok = data.beneficiaries.filter((b) => b.iban && !stale.has(b.id)).length;
      const r = share(ok, data.beneficiaries.length, "", "لا مستفيدون نشطون.");
      if (r.status === "na") return r;
      const noIban = data.beneficiaries.filter((b) => !b.iban).length;
      const owed = data.beneficiaries.filter((b) => stale.has(b.id)).length;
      const parts = [noIban && `${noIban} بلا آيبان`, owed && `${owed} له مستحق لم يُحوَّل منذ أكثر من 30 يوماً`].filter(Boolean).join("، ");
      return { ...r, note: `${ok} من ${data.beneficiaries.length} مستفيد نشط يُصرف له دون تأخير.${parts ? ` ${parts}.` : ""}` };
    },
    R08: () => {
      // Latest financial year whose distribution deadline (deed schedule, default 3 months) has passed
      const after = data.waqf.distribution_months || 3;
      const fy = closedFiscalYear(t, data.waqf.fiscal_year_end_month || 12, after);
      const due = ymd(fy.deadline);
      if (yieldIncome(fy.start, fy.end) <= 0) return { status: "na", value: 0, note: `لا ريع مسجل في السنة المالية ${fy.label}.` };
      const ok = data.distributions.some((x) => x.status === "completed" && x.distribution_date && d(x.distribution_date) >= fy.start && d(x.distribution_date) <= fy.deadline);
      return ok ? { status: "met", value: 1, note: `وُزّع ريع السنة المالية ${fy.label} قبل ${due}.` } : { status: "failed", value: 0, note: `لا توزيع منفذ لريع السنة المالية ${fy.label} حتى ${due}.` };
    },
    R06: () => {
      // Two checks: beneficiaries' shares per purpose match the deed's shares, and each distribution
      // of the last 12 months paid each purpose its deed share of the amount distributed
      const purposes = data.purposes;
      if (!purposes.length) return { status: "missing", value: 0, note: "سجّل مصارف الوقف وحصصها من الصك في صفحة الصك والشروط." };
      const names = new Set(purposes.map((p) => p.name.trim().toLowerCase()));
      const unclassified = data.beneficiaries.filter((b) => !b.beneficiary_class || !names.has(b.beneficiary_class.trim().toLowerCase())).length;
      const total = Number(data.waqf.total_shares || 0);
      const withShare = purposes.filter((p) => p.share_pct !== null);
      const matching = withShare.filter((p) => {
        const held = data.beneficiaries.filter((b) => b.beneficiary_class?.trim().toLowerCase() === p.name.trim().toLowerCase()).reduce((s, b) => s + Number(b.shares_owned || 0), 0);
        return total > 0 && Math.abs((held / total) * 100 - Number(p.share_pct)) <= 0.5;
      }).length;
      // Each distribution: per-purpose share of the amount within 0.5 points of the deed, nothing paid outside the purposes
      const key = (s: string) => s.trim().toLowerCase();
      const recent = (data.payoutSplits || []).filter((x) => x.total > 0 && d(x.date) > t - 365 * DAY && d(x.date) <= t);
      const distOk = recent.filter((x) => {
        const paid: Record<string, number> = {};
        for (const [k, v] of Object.entries(x.byPurpose)) paid[key(k)] = (paid[key(k)] || 0) + v;
        const outside = Object.entries(paid).filter(([k]) => !names.has(k)).reduce((s, [, v]) => s + v, 0);
        if ((outside / x.total) * 100 > 0.5) return false;
        return withShare.every((p) => Math.abs(((paid[key(p.name)] || 0) / x.total) * 100 - Number(p.share_pct)) <= 0.5);
      });
      const badDates = recent.filter((x) => !distOk.includes(x)).map((x) => x.date).sort().reverse();
      const items = withShare.length + (unclassified ? 1 : 0) + recent.length;
      if (!items) return { status: "met", value: 1, note: "لا حصص محددة في الصك، وكل المستفيدين مصنفون على مصارفه." };
      // Unclassified beneficiaries count as one more failing item
      const r = share(matching + distOk.length, items, "", "");
      const distNote = recent.length
        ? ` ${distOk.length} من ${recent.length} توزيعات خلال 12 شهراً صُرفت وفق حصص الصك${badDates.length ? `؛ راجع توزيع ${badDates[0]}` : ""}.`
        : "";
      const note = `${matching} من ${withShare.length} مصارف تطابق أسهم مستفيديها حصتها في الصك.${unclassified ? ` ${unclassified} مستفيد غير مصنف على مصرف.` : ""}${distNote}`;
      return { ...r, note };
    },
    R09: () => {
      if (!data.conditions.length) return { status: "missing", value: 0, note: "سجّل شروط الواقف في صفحة الصك والشروط." };
      const fy = closedFiscalYear(t, data.waqf.fiscal_year_end_month || 12);
      const log = data.conditionLog.filter((l) => l.fiscal_year === fy.label);
      const missing = data.conditions.filter((c) => !log.some((l) => l.condition_id === c.id)).length;
      if (missing) return { status: "missing", value: 0, note: `أكمل سجل تطبيق الشروط للسنة المالية ${fy.label} (${missing} بند دون حالة).` };
      const departures = log.filter((l) => !l.applied);
      const authorised = departures.filter((l) => {
        const a = data.amendments.find((x) => x.id === l.amendment_id);
        return a && (a.decided_by === "founder" || a.court_ref);
      }).length;
      if (!departures.length) return { status: "met", value: 1, note: `طُبقت كل الشروط في السنة المالية ${fy.label}.` };
      return share(authorised, departures.length, `خروج عن شرط في ${fy.label} له قرار محكمة أو تفسير من الواقف.`, "");
    },
    G02: () => {
      if (!data.conditions.length) return { status: "missing", value: 0, note: "سجّل شروط الواقف أولاً." };
      const fy = closedFiscalYear(t, data.waqf.fiscal_year_end_month || 12);
      const logged = data.conditions.filter((c) => data.conditionLog.some((l) => l.condition_id === c.id && l.fiscal_year === fy.label && (l.applied || l.reason))).length;
      return share(logged, data.conditions.length, `شرط موثق تطبيقه أو سبب عدم تطبيقه في ${fy.label}.`, "");
    },
    R10: () => share(data.beneficiaries.filter((b) => b.national_id && b.nationality && b.birth_date && b.address && b.iban).length, data.beneficiaries.length, "مستفيد نشط بياناته مكتملة.", "لا مستفيدون نشطون."),
    R11: () => share(data.beneficiaries.filter((b) => b.verified_at && d(b.verified_at) >= t - 365 * DAY).length, data.beneficiaries.length, "مستفيد نشط تُحقق من بياناته خلال 12 شهراً.", "لا مستفيدون نشطون."),
    R14: () => data.nazirs.length
      ? data.nazirs.some((n) => !n.saudi_resident)
        ? { status: "failed", value: 0, note: "يوجد ناظر غير مقيم في المملكة." }
        : share(data.nazirs.filter((n) => n.national_id).length, data.nazirs.length, "ناظر هويته مسجلة.", "")
      : { status: "missing", value: 0, note: "لا ناظر مسجل في ملف الوقف." },
    R15: () => data.nazirs.length
      ? share(data.nazirs.filter((n) => n.appointment_ref && n.appointment_court).length, data.nazirs.length, "ناظر صك تعيينه ومحكمته مسجلان.", "")
      : { status: "missing", value: 0, note: "لا ناظر مسجل في ملف الوقف." },
    R23: () => {
      const open = data.contracts.filter((c) => c.related_party && !c.disclosed_to_gaw_at).length;
      if (!data.contracts.length) return { status: "na", value: 0, note: "لا عقود نشطة." };
      return open ? { status: "failed", value: 0, note: `${open} عقد نشط مع طرف ذي علاقة دون إفصاح للهيئة.` } : { status: "met", value: 1, note: "لا عقد نشط مع طرف ذي علاقة مسجل." };
    },
    R26: () => {
      const enc = data.assets.filter((a) => a.encumbrance && a.encumbrance !== "none");
      // Notices exist only for encumbrances made after deadlines were tracked; older ones are judged on the court permission
      const noticeLate = (id: string) => data.deadlines.some((x) => x.kind === "encumbrance_notice" && x.source_id === id && x.status !== "cancelled" && isLate(x));
      return share(enc.filter((a) => a.encumbrance_court_ref && !noticeLate(a.id)).length, enc.length, "أصل مرهون أو مستبدل له إذن محكمة وأُبلغت الهيئة في موعده.", "");
    },
    R30: () => {
      const old = liveAssets.filter((a) => ["real_estate", "agricultural"].includes(a.category) && d(a.created_at) <= t - 730 * DAY);
      const earns = (id: string) => data.transactions.some((x) => x.asset_id === id && x.type === "income" && x.transaction_date && d(x.transaction_date) >= t - 730 * DAY);
      const idle = old.filter((a) => !earns(a.id));
      // An idle asset is covered by an active revival plan whose target date hasn't passed
      const planned = idle.filter((a) => data.revivalPlans.some((p) => p.asset_id === a.id && d(p.target_date) >= t));
      const lapsed = idle.filter((a) => !planned.includes(a) && data.revivalPlans.some((p) => p.asset_id === a.id)).length;
      const r = share(old.length - idle.length + planned.length, old.length, "", "لا أصول عقارية أو زراعية عمرها سنتان.");
      if (r.status === "na") return r;
      const parts = [`${old.length - idle.length} من ${old.length} أصل عمره سنتان له دخل خلال السنتين`];
      if (planned.length) parts.push(`${planned.length} معطل له خطة إحياء قائمة`);
      if (idle.length - planned.length) parts.push(`${idle.length - planned.length} معطل دون خطة سارية${lapsed ? ` (${lapsed} تجاوزت خطته موعدها)` : ""}`);
      return { ...r, note: parts.join("، ") + "." };
    },
    G03: () => share(data.assets.filter((a) => a.asset_class).length, data.assets.length, "أصل مصنف.", "لا أصول مسجلة."),
    G05: () => share(liveAssets.filter((a) => a.valuation_date && d(a.valuation_date) >= t - 365 * DAY).length, liveAssets.length, "أصل قُيّم خلال 12 شهراً.", "لا أصول مسجلة."),
    G13: () => share(data.decisions.filter((x) => x.reason && x.impact_analysis).length, data.decisions.length, "قرار خلال 12 شهراً موثق السبب وتحليل الأثر.", "لا قرارات خلال 12 شهراً."),
  };

  const results: Result[] = RULES.map((rule) => {
    const evidence = data.evidence.filter((e) => e.rule_code === rule.code);
    if (!applies(rule)) return { rule, status: "na", value: 0, note: rule.scope === "has_products" ? "لا تنطبق ما لم يكن للوقف منتج استثماري معتمد." : "لا تنطبق على هذا الوقف.", evidence };
    if (rule.basis === "auto" && auto[rule.code]) return { rule, ...auto[rule.code](), evidence };
    const own = checked[rule.code]?.();
    if (own) return { rule, ...own, evidence };
    const current = evidence.filter((e) =>
      (!e.valid_until || d(e.valid_until) >= t) && (!rule.freshMonths || d(e.evidence_date) >= t - rule.freshMonths * 30.5 * DAY));
    if (current.length) return { rule, status: "met", value: 1, note: `دليل ساري: ${current[0].title}`, evidence };
    if (evidence.length) return { rule, status: "expired", value: 0, note: "الدليل المسجل انتهت مدته؛ سجّل دليلاً أحدث.", evidence };
    return { rule, status: "missing", value: 0, note: rule.evidenceHint ? `المطلوب: ${rule.evidenceHint}.` : "لا دليل مسجل.", evidence };
  });

  const score = (rs: Result[]) => {
    const live = rs.filter((r) => r.status !== "na");
    const possible = live.reduce((s, r) => s + WEIGHT[r.rule.severity], 0);
    return possible ? (live.reduce((s, r) => s + WEIGHT[r.rule.severity] * r.value, 0) / possible) * 100 : null;
  };
  const binding = results.filter((r) => r.rule.code.startsWith("R"));
  const guidance = results.filter((r) => r.rule.code.startsWith("G"));
  const raw = score(binding);
  const capped = binding.some((r) => r.rule.severity === "critical" && r.status !== "na" && r.value < 1);
  const byPrinciple: Record<string, number | null> = {};
  for (const p of ["P1", "P2", "P3", "P4", "P5", "P6", "P7"]) byPrinciple[p] = score(guidance.filter((r) => r.rule.principle === p));

  return {
    results,
    regulatory: raw === null ? null : capped ? Math.min(raw, CRITICAL_CAP) : raw,
    capped,
    maturity: score(guidance),
    byPrinciple,
    tierKnown,
  };
}
