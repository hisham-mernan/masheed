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
