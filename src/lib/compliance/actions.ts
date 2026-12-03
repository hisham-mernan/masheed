"use server";

import { cookies } from "next/headers";
import { revalidatePath } from "next/cache";
import { getAccountContext } from "@/lib/account";
import type { FormState } from "@/lib/platform-actions";
import { RULES } from "./rules";

const text = (fd: FormData, k: string, max = 2000) => String(fd.get(k) ?? "").trim().slice(0, max);
const date = (fd: FormData, k: string) => (/^\d{4}-\d{2}-\d{2}$/.test(text(fd, k, 10)) ? text(fd, k, 10) : null);

// The waqf in view (a platform admin's selected waqf, else the user's own)
async function waqfContext() {
  const ctx = await getAccountContext();
  if (!ctx) return null;
  let waqfId = ctx.profile?.waqf_id as string | null;
  if (ctx.isPlatformAdmin) {
    const sel = (await cookies()).get("masheed_waqf")?.value;
    if (sel && sel !== "all") waqfId = sel;
  }
  return waqfId ? { ...ctx, waqfId } : null;
}

export async function addEvidence(_: FormState, fd: FormData): Promise<FormState> {
  const ctx = await waqfContext();
  if (!ctx) return { status: "error", message: "اختر وقفاً محدداً أولاً" };
  if (!ctx.isPlatformAdmin && !["admin", "supervisor"].includes(ctx.profile?.role || "")) return { status: "error", message: "تسجيل الأدلة للمدير والمشرف" };
  const rule = text(fd, "rule_code", 3);
  if (!RULES.some((r) => r.code === rule)) return { status: "error", message: "قاعدة غير معروفة" };
  const title = text(fd, "title", 200);
  const evidenceDate = date(fd, "evidence_date");
  const validUntil = date(fd, "valid_until");
  const kind = text(fd, "kind", 20);
  if (title.length < 3) return { status: "error", message: "اكتب وصف الدليل" };
  if (!evidenceDate) return { status: "error", message: "حدد تاريخ الدليل" };
  if (validUntil && validUntil < evidenceDate) return { status: "error", message: "تاريخ الانتهاء قبل تاريخ الدليل" };
  const { error } = await ctx.supabase.from("compliance_evidence").insert({
    waqf_id: ctx.waqfId, rule_code: rule, title, evidence_date: evidenceDate, valid_until: validUntil,
    kind: ["document", "court_ref", "filing_ref", "declaration"].includes(kind) ? kind : "document",
    reference: text(fd, "reference", 80) || null, document_id: text(fd, "document_id", 40) || null, notes: text(fd, "notes") || null,
  });
  if (error) return { status: "error", message: error.message.includes("document_other_waqf") ? "المستند لا يخص هذا الوقف" : "تعذّر تسجيل الدليل" };
  revalidatePath("/dashboard/compliance/rules");
  revalidatePath("/dashboard");
  return { status: "ok", message: "سُجّل الدليل" };
}

export async function withdrawEvidence(id: string) {
  const ctx = await waqfContext();
  if (!ctx) return { error: "اختر وقفاً محدداً أولاً" };
  // RLS lets only the waqf's admin update; a refused update changes no rows rather than erroring
  const { data, error } = await ctx.supabase.from("compliance_evidence").update({ status: "withdrawn", withdrawn_reason: "سحبه المدير" })
    .eq("id", id).eq("waqf_id", ctx.waqfId).eq("status", "active").select("id");
  if (error || !data?.length) return { error: "سحب الدليل لمدير الوقف فقط" };
  revalidatePath("/dashboard/compliance/rules");
  revalidatePath("/dashboard");
  return { success: true };
}

// ---- Report filing register (migration 40): approved statements and budgets, the auditor and the GAW filing ----
const FILING_ERRORS: Record<string, string> = {
  document_other_waqf: "المستند لا يخص هذا الوقف",
  meeting_other_waqf: "الاجتماع لا يخص هذا الوقف",
  report_date_future: "التاريخ في المستقبل",
  report_filed: "التقرير أُودع لدى الهيئة ولا يُعدّل؛ يسحبه المدير ويُسجَّل من جديد",
  report_withdrawn: "السجل مسحوب",
  report_withdraw_admin: "السحب لمدير الوقف فقط",
  report_approval_locked: "بيانات الاعتماد لا تُعدّل بعد تسجيلها",
  report_filings_one_active: "هذا التقرير لهذه السنة مسجل؛ اسحب السجل القائم أولاً",
  duplicate: "هذا التقرير لهذه السنة مسجل؛ اسحب السجل القائم أولاً",
  check: "تحقق من البيانات: الإيداع يحتاج تاريخه ومرجعه معاً، والمراجع يحتاج اسمه وترخيصه معاً، ولا يسبق الإيداع الاعتماد",
};
const filingError = (msg: string, fallback: string) => Object.entries(FILING_ERRORS).find(([k]) => msg.includes(k))?.[1] || fallback;

function revalidateFilings() {
  revalidatePath("/dashboard/reports/filings");
  revalidatePath("/dashboard/compliance/rules");
  revalidatePath("/dashboard");
}

export async function addReportFiling(_: FormState, fd: FormData): Promise<FormState> {
  const ctx = await waqfContext();
  if (!ctx) return { status: "error", message: "اختر وقفاً محدداً أولاً" };
  if (!ctx.isPlatformAdmin && !["admin", "supervisor"].includes(ctx.profile?.role || "")) return { status: "error", message: "تسجيل التقارير للمدير والمشرف" };
  const kind = text(fd, "kind", 30);
  if (!["financial_statements", "budget"].includes(kind)) return { status: "error", message: "اختر نوع التقرير" };
  const year = Number(text(fd, "fiscal_year", 4));
  if (!Number.isInteger(year) || year < 2000 || year > 2100) return { status: "error", message: "اكتب السنة المالية، مثل 2025" };
  const documentId = text(fd, "document_id", 40);
  if (!documentId) return { status: "error", message: "أرفق التقرير المعتمد من أرشيف المستندات" };
  const approvedOn = date(fd, "approved_on");
  if (!approvedOn) return { status: "error", message: "حدد تاريخ الاعتماد" };
  const approvedBy = text(fd, "approved_by", 200);
  if (approvedBy.length < 2) return { status: "error", message: "اكتب جهة الاعتماد، مثل مجلس النظارة" };
  const { error } = await ctx.supabase.from("report_filings").insert({
    waqf_id: ctx.waqfId, kind, fiscal_year: year, document_id: documentId, approved_on: approvedOn, approved_by: approvedBy,
    meeting_id: text(fd, "meeting_id", 40) || null,
  });
  if (error) return { status: "error", message: filingError(error.message + " " + (error.code === "23505" ? "duplicate" : ""), "تعذّر تسجيل التقرير") };
  revalidateFilings();
  return { status: "ok", message: "سُجّل اعتماد التقرير" };
}

// Adds the auditor and/or the GAW filing to approved statements; each pair is given together or left out
export async function updateReportFiling(_: FormState, fd: FormData): Promise<FormState> {
  const ctx = await waqfContext();
  if (!ctx) return { status: "error", message: "اختر وقفاً محدداً أولاً" };
  const id = text(fd, "id", 40);
  const auditor = text(fd, "auditor_name", 200), license = text(fd, "auditor_license", 40);
  const filedOn = date(fd, "filed_on"), ref = text(fd, "gaw_reference", 80);
  if (!!auditor !== !!license) return { status: "error", message: "اكتب اسم المراجع ورقم ترخيصه معاً" };
  if (!!filedOn !== !!ref) return { status: "error", message: "اكتب تاريخ الإيداع ومرجعه في بوابة الهيئة معاً" };
  if (!auditor && !filedOn) return { status: "error", message: "لا شيء لحفظه" };
  const patch: Record<string, string> = {};
  if (auditor) Object.assign(patch, { auditor_name: auditor, auditor_license: license });
  if (filedOn) Object.assign(patch, { filed_on: filedOn, gaw_reference: ref });
  const { data, error } = await ctx.supabase.from("report_filings").update(patch)
    .eq("id", id).eq("waqf_id", ctx.waqfId).eq("kind", "financial_statements").eq("status", "active").select("id");
  if (error) return { status: "error", message: filingError(error.message, "تعذّر الحفظ") };
  if (!data?.length) return { status: "error", message: "التحديث للمدير والمشرف" };
  revalidateFilings();
  return { status: "ok", message: filedOn ? "سُجّل الإيداع لدى الهيئة" : "سُجّل المراجع" };
}

export async function withdrawReportFiling(id: string) {
  const ctx = await waqfContext();
  if (!ctx) return { error: "اختر وقفاً محدداً أولاً" };
  const { data, error } = await ctx.supabase.from("report_filings").update({ status: "withdrawn", withdrawn_reason: "سحبه المدير" })
    .eq("id", id).eq("waqf_id", ctx.waqfId).eq("status", "active").select("id");
  if (error || !data?.length) return { error: error ? filingError(error.message, "تعذّر السحب") : "السحب لمدير الوقف فقط" };
  revalidateFilings();
  return { success: true };
}
