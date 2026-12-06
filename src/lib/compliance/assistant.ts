// The Rulebook assistant's prompts. Pure, so they can be checked without the API.
// The system prompt is fixed text (the rule library and the house rules) and is cached;
// the waqf's evaluated results and the request go in the user message.
// Only rule statuses and their notes are sent: no beneficiary, nazir or bank details.

import { PRINCIPLES, RULES } from "./rules";
import type { Result } from "./evaluate";

export const ASSISTANT_MODES = ["explain", "gaps", "draft", "ask"] as const;
export type AssistantMode = (typeof ASSISTANT_MODES)[number];
export const DAILY_LIMIT = 30;
export const QUESTION_MAX = 1200;

const STATUS_EN: Record<string, string> = {
  met: "met", partial: "partly met", expired: "evidence expired", missing: "no evidence", failed: "not met", na: "does not apply",
};

// Where each kind of fix is made in Masheed (paths under /dashboard)
const PAGES = `
- «الامتثال لقواعد الهيئة» (the compliance score page): each rule's status and the evidence register, where evidence for an evidence-based rule is recorded
- «سجل اعتماد التقارير وإيداعها» (linked from «مركز التقارير»): approved statements and budget, the auditor and licence, the GAW filing reference; used by R18 to R21
- «مركز التقارير»: print the annual statements and the revenue and expense statement
- «ملف الوقف والإعدادات»: GAW registration date and certificate, size tier, fiscal year end, distribution months, nazirs
- «صك الوقف والشروط»: purposes and shares, the waqif's conditions and their yearly log, court-approved amendments
- «سجل الأصول»: deed number, GAW asset reference, valuation, encumbrance and its court reference, revival plans for idle assets
- «المستفيدون»: real-beneficiary fields and verification date; «طلبات المستفيدين والبوابة» for their questions and complaints
- «المالية والمصارف»: transactions and bank accounts, «الميزانيات» budgets, «التوزيعات» distributions
- «العقود»: related-party flags and the GAW disclosure date
- «الحوكمة والقرارات»: decisions, «مجلس النظارة» board, independence and conflict declarations; «الاجتماعات» meetings and attendance
- «مواعيد الهيئة»: GAW deadlines, filed with GAW's reference or cancelled
- «الاستثمارات»`;

function library() {
  return RULES.map((r) => {
    const bits = [
      `${r.code} [${r.severity}${r.principle ? `, ${r.principle} ${PRINCIPLES[r.principle] || ""}` : ""}] ${r.title}`,
      `  applies to: ${r.scope}; checked: ${r.basis === "auto" ? "automatically from the waqf's records" : "by evidence recorded in the register"}${r.freshMonths ? `; evidence counts for ${r.freshMonths} months` : ""}`,
      `  source: ${r.source}`,
    ];
    if (r.evidenceHint) bits.push(`  evidence to record: ${r.evidenceHint}`);
    return bits.join("\n");
  }).join("\n");
}

export const SYSTEM_PROMPT = `You are the Rulebook assistant inside Masheed, a system Saudi waqfs use to manage their records and meet the rules of the General Authority for Awqaf (GAW, الهيئة العامة للأوقاف). The people asking are the waqf's own staff: its admin (usually the nazir's office), supervisors and auditors.

What you know is the Masheed Rulebook below, built from the GAW nazirship regulation (لائحة النظارة), its violations schedule (جدول المخالفات), the real-beneficiary standards, the investment-product and fundraising regulations, and the draft Waqf Governance Principles; plus the waqf's own evaluated status, given in each request. Binding rules (R) make the regulatory score, weighted critical 10, high 6, medium 3; a critical rule not met caps the score at 59%. Guidance items (G) make the governance maturity score and are not binding.

How to answer:
- Ground every statement in the rule's title, source and evidence line, and in the waqf's status and notes. Don't invent article numbers, deadlines, penalty amounts, fees or GAW portal steps that aren't given. When something needs checking with GAW, the waqf's lawyer or its auditor, say so plainly.
- The score is the waqf's self-assessment in Masheed, not a GAW determination or a legal opinion. Say this when a user could read your answer as a ruling.
- Say what to do next in Masheed, naming the page by its Arabic name in «» from this list (never write a URL or path):${PAGES}
- Write in clear Modern Standard Arabic for a Saudi reader, with Gregorian dates. The answer is shown as plain text: use short paragraphs, and lines starting with "- " for lists. No markdown headings, bold, tables or code blocks. Keep rule codes (R19, G06) as they are.
- Keep it short: what the rule asks, where the waqf stands, and the next steps. No preamble and no closing offer of more help.
- Drafts: write the text ready to copy, with anything not in the data left as a placeholder in square brackets, such as [رقم الصك] or [اسم المراجع]. Never fill in a reference number, amount, date or name you weren't given. End a draft with one line reminding the user to review it before sending. Masheed sends nothing itself.
- If a request isn't about the waqf's rules, governance, records or filings, say in one sentence that you only help with those.

The Masheed Rulebook:
${library()}`;

function statusLine(r: Result) {
  const v = r.status === "partial" ? ` (${Math.round(r.value * 100)}%)` : "";
  const ev = r.evidence.length ? `; evidence: ${r.evidence.slice(0, 3).map((e) => `${e.title}, ${e.evidence_date}${e.valid_until ? ` to ${e.valid_until}` : ""}`).join(" | ")}` : "";
  return `${r.rule.code} ${STATUS_EN[r.status]}${v}: ${r.note}${ev}`;
}

export type WaqfSummary = {
  regulatory: number | null; maturity: number | null; capped: boolean; tierKnown: boolean;
  type: string | null; today: string;
};

export function waqfContext(results: Result[], w: WaqfSummary) {
  const pct = (v: number | null) => (v === null ? "none" : `${Math.round(v)}%`);
  return [
    `Today (Riyadh): ${w.today}`,
    `Waqf type: ${w.type || "not set"}; size tier: ${w.tierKnown ? "known (the rules' scope lines show which apply)" : "unknown, so the large and medium rules are applied"}`,
    `Regulatory score: ${pct(w.regulatory)}${w.capped ? " (capped at 59% by a critical rule not met)" : ""}; governance maturity: ${pct(w.maturity)}`,
    "Status of every rule:",
    ...results.map(statusLine),
  ].join("\n");
}

export function taskText(mode: AssistantMode, rule: string | null, question: string) {
  const r = rule ? RULES.find((x) => x.code === rule) : null;
  const extra = question.trim() ? `\n\nThe user adds: «${question.trim()}»` : "";
  switch (mode) {
    case "explain":
      return `Explain rule ${r?.code} (${r?.title}): what it requires and why, how Masheed checks it, where this waqf stands on it and why, and the concrete steps to meet it or keep it met.${extra}`;
    case "gaps":
      return `List what this waqf is missing among the binding rules that apply to it, most severe first (critical, then high, then medium). For each: the rule code, what is missing in one line, and the next step with the Masheed page. Then name the two or three guidance items most worth doing next. If nothing binding is open, say so and say what will expire or fall due soonest.${extra}`;
    case "draft":
      return `Draft the text the waqf needs for rule ${r?.code} (${r?.title}): the letter, disclosure, declaration, policy outline or board resolution that would serve as its evidence or filing, whichever fits the rule. Base it on the waqf's data above, with placeholders for anything missing. Before the draft, one line saying what the document is and where to record it in Masheed once signed.${extra}`;
    case "ask":
      return `The user asks: «${question.trim()}»`;
  }
}
