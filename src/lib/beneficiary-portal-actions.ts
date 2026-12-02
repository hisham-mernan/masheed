"use server";

import { cookies, headers } from "next/headers";
import { revalidatePath } from "next/cache";
import { getAccountContext } from "@/lib/account";
import type { FormState } from "@/lib/platform-actions";
import { notifyRequestAnswered, sendBeneficiaryInvite } from "@/lib/notify";

const text = (fd: FormData, k: string, max = 4000) => String(fd.get(k) ?? "").trim().slice(0, max);
const date = (fd: FormData, k: string) => (/^\d{4}-\d{2}-\d{2}$/.test(text(fd, k, 10)) ? text(fd, k, 10) : null);
const PAGE = "/dashboard/beneficiary/requests";

// The waqf in view and the user's role there. The database checks the same rules again.
async function staff(adminOnly = false) {
  const ctx = await getAccountContext();
  if (!ctx) return { error: "سجّل الدخول أولاً" } as const;
  let waqfId = ctx.profile?.waqf_id as string | null;
  if (ctx.isPlatformAdmin) {
    const sel = (await cookies()).get("masheed_waqf")?.value;
    if (sel && sel !== "all") waqfId = sel;
  }
  if (!waqfId) return { error: "اختر وقفاً محدداً أولاً" } as const;
  const role = ctx.profile?.role || "";
  if (!ctx.isPlatformAdmin && (adminOnly ? role !== "admin" : !["admin", "supervisor"].includes(role))) {
    return { error: adminOnly ? "هذا الإجراء لمدير الوقف" : "هذا الإجراء للمدير والمشرف" } as const;
  }
  return { supabase: ctx.supabase, waqfId } as const;
}

const done = (message: string): FormState => {
  revalidatePath(PAGE);
  revalidatePath("/dashboard/compliance/rules");
  revalidatePath("/dashboard");
  return { status: "ok", message };
};

export async function inviteBeneficiary(_: FormState, fd: FormData): Promise<FormState> {
  const ctx = await staff();
  if ("error" in ctx) return { status: "error", message: ctx.error };
  const email = text(fd, "email", 254);
  const { data: code, error } = await ctx.supabase.rpc("create_beneficiary_invite", { p_beneficiary: text(fd, "beneficiary_id", 40), p_email: email });
  if (error || !code) {
    const m = error?.message || "";
    return { status: "error", message: m.includes("already_linked") ? "لهذا المستفيد دخول قائم" : m.includes("email_invalid") ? "البريد الإلكتروني غير صحيح" : m.includes("beneficiary_inactive") ? "المستفيد غير نشط" : "تعذّر إنشاء الدعوة" };
  }
  const h = await headers();
  const host = h.get("x-forwarded-host") || h.get("host") || "system.masheedwaqf.com";
  const proto = h.get("x-forwarded-proto") || (host.startsWith("localhost") ? "http" : "https");
  const link = `${proto}://${host}/portal/join?code=${code}`;
  const { data: waqf } = await ctx.supabase.from("waqfs").select("name").eq("id", ctx.waqfId).single();
  const sent = await sendBeneficiaryInvite(email, link, waqf?.name || "الوقف");
  revalidatePath(PAGE);
  return {
    status: "ok",
    message: sent === "sent"
      ? `أُرسلت الدعوة إلى بريد المستفيد. الرابط نفسه إن احتجته (صالح 7 أيام ولبريده فقط): ${link}`
      : `أرسل هذا الرابط للمستفيد (صالح 7 أيام ولبريده فقط): ${link}${sent === "failed" ? " — تعذّر إرسال البريد تلقائياً." : ""}`,
  };
}

export async function unlinkBeneficiary(id: string) {
  const ctx = await staff(true);
  if ("error" in ctx) return { error: ctx.error };
  const { error } = await ctx.supabase.rpc("unlink_beneficiary_user", { p_beneficiary: id });
  if (error) return { error: "تعذّر الإلغاء" };
  revalidatePath(PAGE);
  return { success: true };
}

export async function answerRequest(_: FormState, fd: FormData): Promise<FormState> {
  const ctx = await staff();
  if ("error" in ctx) return { status: "error", message: ctx.error };
  const status = text(fd, "status", 10);
  const response = text(fd, "response", 4000);
  if (!["answered", "rejected"].includes(status)) return { status: "error", message: "اختر الإجراء" };
  if (response.length < 2) return { status: "error", message: "اكتب الرد" };
  // RLS lets only the waqf's staff update; a refused update changes no rows rather than erroring
  const { data, error } = await ctx.supabase.from("beneficiary_requests").update({ status, response })
    .eq("id", text(fd, "id", 40)).eq("waqf_id", ctx.waqfId).eq("status", "open").select("id");
  if (error || !data?.length) return { status: "error", message: "تعذّر حفظ الرد، أو سبق الرد على الطلب" };
  await notifyRequestAnswered(data[0].id);
  return done("أُرسل الرد للمستفيد");
}

export async function applyDataUpdate(id: string) {
  const ctx = await staff(true);
  if ("error" in ctx) return { error: ctx.error };
  const { error } = await ctx.supabase.rpc("apply_beneficiary_update", { p_request: id });
  if (error) return { error: error.message.includes("not_allowed") ? "التطبيق لمدير الوقف" : "تعذّر التطبيق" };
  await notifyRequestAnswered(id);
  revalidatePath(PAGE);
  revalidatePath("/dashboard/beneficiary");
  return { success: true };
}

export async function saveResponseDays(_: FormState, fd: FormData): Promise<FormState> {
  const ctx = await staff(true);
  if ("error" in ctx) return { status: "error", message: ctx.error };
  const days = Number(text(fd, "days", 3));
  if (!Number.isInteger(days) || days < 1 || days > 60) return { status: "error", message: "مدة الرد من 1 إلى 60 يوم عمل" };
  const { data, error } = await ctx.supabase.from("waqfs").update({ beneficiary_response_days: days }).eq("id", ctx.waqfId).select("id");
  if (error || !data?.length) return { status: "error", message: "تعذّر الحفظ" };
  return done("حُفظت مدة الرد");
}

export async function publishStatement(_: FormState, fd: FormData): Promise<FormState> {
  const ctx = await staff(true);
  if ("error" in ctx) return { status: "error", message: ctx.error };
  const from = date(fd, "from"), to = date(fd, "to");
  if (!from || !to) return { status: "error", message: "حدد بداية الفترة ونهايتها" };
  const { error } = await ctx.supabase.rpc("publish_beneficiary_statement", { p_waqf: ctx.waqfId, p_from: from, p_to: to, p_note: text(fd, "note", 2000) || null });
  if (error) return { status: "error", message: error.message.includes("period_in_future") ? "نهاية الفترة في المستقبل" : error.message.includes("period_invalid") ? "نهاية الفترة قبل بدايتها" : "تعذّر النشر" };
  return done("نُشرت القائمة للمستفيدين");
}

export async function withdrawStatement(id: string) {
  const ctx = await staff(true);
  if ("error" in ctx) return { error: ctx.error };
  const { data, error } = await ctx.supabase.from("beneficiary_statements").update({ status: "withdrawn" }).eq("id", id).eq("waqf_id", ctx.waqfId).select("id");
  if (error || !data?.length) return { error: "تعذّر السحب" };
  revalidatePath(PAGE);
  return { success: true };
}
