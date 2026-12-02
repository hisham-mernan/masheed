"use server";

import { cookies } from "next/headers";
import { revalidatePath } from "next/cache";
import { getAccountContext } from "@/lib/account";
import type { FormState } from "@/lib/platform-actions";

const text = (fd: FormData, k: string, max = 4000) => String(fd.get(k) ?? "").trim().slice(0, max);
const date = (fd: FormData, k: string) => (/^\d{4}-\d{2}-\d{2}$/.test(text(fd, k, 10)) ? text(fd, k, 10) : null);

async function context() {
  const ctx = await getAccountContext();
  if (!ctx) return null;
  let waqfId = ctx.profile?.waqf_id as string | null;
  if (ctx.isPlatformAdmin) {
    const sel = (await cookies()).get("masheed_waqf")?.value;
    if (sel && sel !== "all") waqfId = sel;
  }
  return waqfId ? { ...ctx, waqfId, role: ctx.profile?.role || "" } : null;
}

const MSG: [string, string][] = [
  ["not_self", "لا يغيّر المستخدم صلاحيته ولا يزيل نفسه"],
  ["last_admin", "يبقى للوقف مدير واحد على الأقل"],
  ["owner", "مالك الحساب (صاحب الاشتراك) لا يُزال ولا تُخفَّض صلاحيته"],
  ["reason_required", "اكتب سبب الإزالة"],
  ["role_invalid", "صلاحية غير معروفة"],
  ["not_allowed", "هذا الإجراء لمدير الوقف"],
  ["not_management", "الرد على الملاحظة للمدير أو المشرف"],
  ["not_auditor", "إقفال الملاحظة أو إعادتها للمراجع"],
  ["same_person", "لا يرد على الملاحظة من أثارها، ولا يقفلها من رد عليها"],
  ["finding_closed", "الملاحظة مقفلة"],
  ["note_required", "اكتب ملاحظة الإقفال"],
  ["response_required", "اكتب الرد"],
];
const friendly = (m: string, fallback: string) => MSG.find(([k]) => m.includes(k))?.[1] || fallback;
const USERS = "/dashboard/compliance";
const FINDINGS = "/dashboard/compliance/findings";

export async function changeRole(_: FormState, fd: FormData): Promise<FormState> {
  const ctx = await context();
  if (!ctx) return { status: "error", message: "اختر وقفاً محدداً أولاً" };
  const { error } = await ctx.supabase.rpc("set_member_role", { p_user: text(fd, "user_id", 40), p_role: text(fd, "role", 12) });
  if (error) return { status: "error", message: friendly(error.message, "تعذّر تغيير الصلاحية") };
  revalidatePath(USERS);
  return { status: "ok", message: "غُيّرت الصلاحية" };
}

export async function removeMember(_: FormState, fd: FormData): Promise<FormState> {
  const ctx = await context();
  if (!ctx) return { status: "error", message: "اختر وقفاً محدداً أولاً" };
  const { error } = await ctx.supabase.rpc("remove_member", { p_user: text(fd, "user_id", 40), p_reason: text(fd, "reason", 300) });
  if (error) return { status: "error", message: friendly(error.message, "تعذّرت الإزالة") };
  revalidatePath(USERS);
  return { status: "ok", message: "أُزيل المستخدم من الوقف" };
}

export async function revokeInvite(id: string) {
  const ctx = await context();
  if (!ctx) return { error: "اختر وقفاً محدداً أولاً" };
  const { error } = await ctx.supabase.rpc("revoke_invite", { p_invite: id });
  if (error) return { error: friendly(error.message, "تعذّر الإلغاء") };
  revalidatePath(USERS);
  return { success: true };
}

const AREAS = ["finance", "distributions", "assets", "beneficiaries", "contracts", "governance", "compliance", "other"];

export async function raiseFinding(_: FormState, fd: FormData): Promise<FormState> {
  const ctx = await context();
  if (!ctx) return { status: "error", message: "اختر وقفاً محدداً أولاً" };
  if (!ctx.isPlatformAdmin && !["auditor", "admin"].includes(ctx.role)) return { status: "error", message: "تسجيل الملاحظات للمراجع أو المدير" };
  const area = text(fd, "area", 20), severity = text(fd, "severity", 10);
  const title = text(fd, "title", 200), detail = text(fd, "detail", 4000);
  if (!AREAS.includes(area) || !["low", "medium", "high"].includes(severity)) return { status: "error", message: "اختر المجال والأهمية" };
  if (title.length < 3 || detail.length < 3) return { status: "error", message: "اكتب عنوان الملاحظة وتفاصيلها" };
  const { error } = await ctx.supabase.from("audit_findings").insert({ waqf_id: ctx.waqfId, area, severity, title, detail, due_date: date(fd, "due_date") });
  if (error) return { status: "error", message: "تعذّر تسجيل الملاحظة" };
  revalidatePath(FINDINGS);
  return { status: "ok", message: "سُجّلت الملاحظة" };
}

// step: respond (management) | reopen | close (auditor)
export async function moveFinding(_: FormState, fd: FormData): Promise<FormState> {
  const ctx = await context();
  if (!ctx) return { status: "error", message: "اختر وقفاً محدداً أولاً" };
  const step = text(fd, "step", 10);
  const note = text(fd, "note", 4000);
  const patch = step === "respond" ? { status: "responded", response: note || null }
    : step === "close" ? { status: "closed", closing_note: note || null }
    : step === "reopen" ? { status: "open" } : null;
  if (!patch) return { status: "error", message: "إجراء غير معروف" };
  const { data, error } = await ctx.supabase.from("audit_findings").update(patch).eq("id", text(fd, "id", 40)).eq("waqf_id", ctx.waqfId).select("id");
  if (error || !data?.length) return { status: "error", message: friendly(error?.message || "", "تعذّر الحفظ") };
  revalidatePath(FINDINGS);
  return { status: "ok", message: step === "respond" ? "أُرسل الرد للمراجع" : step === "close" ? "أُقفلت الملاحظة" : "أُعيدت الملاحظة" };
}
