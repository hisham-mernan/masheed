"use server";

import { cookies } from "next/headers";
import { revalidatePath } from "next/cache";
import { getAccountContext } from "@/lib/account";
import type { FormState } from "@/lib/platform-actions";

const text = (fd: FormData, k: string, max = 2000) => String(fd.get(k) ?? "").trim().slice(0, max);
const date = (fd: FormData, k: string) => (/^\d{4}-\d{2}-\d{2}$/.test(text(fd, k, 10)) ? text(fd, k, 10) : null);
const today = () => new Date(Date.now() + 3 * 3600_000).toISOString().slice(0, 10);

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

const refresh = (message: string): FormState => {
  revalidatePath("/dashboard/deadlines");
  revalidatePath("/dashboard/compliance/rules");
  revalidatePath("/dashboard/calendar");
  revalidatePath("/dashboard");
  return { status: "ok", message };
};

export async function addGawRequest(_: FormState, fd: FormData): Promise<FormState> {
  const ctx = await waqfContext();
  if (!ctx) return { status: "error", message: "اختر وقفاً محدداً أولاً" };
  if (!ctx.isPlatformAdmin && !["admin", "supervisor"].includes(ctx.profile?.role || "")) return { status: "error", message: "تسجيل طلبات الهيئة للمدير والمشرف" };
  const title = text(fd, "title", 200);
  const received = date(fd, "opened_on");
  const due = date(fd, "due_date");
  if (title.length < 3) return { status: "error", message: "اكتب موضوع الطلب" };
  if (!received || !due) return { status: "error", message: "حدد تاريخ ورود الطلب وموعد الرد" };
  if (received > today()) return { status: "error", message: "تاريخ ورود الطلب في المستقبل" };
  if (due < received) return { status: "error", message: "موعد الرد قبل تاريخ ورود الطلب" };
  const { error } = await ctx.supabase.from("gaw_deadlines").insert({
    waqf_id: ctx.waqfId, kind: "gaw_request", rule_code: "R29", title, opened_on: received, due_date: due,
    request_ref: text(fd, "request_ref", 80) || null, notes: text(fd, "notes") || null,
  });
  if (error) return { status: "error", message: "تعذّر تسجيل الطلب" };
  return refresh("سُجّل طلب الهيئة");
}

// File (with GAW's reference) or cancel (with a reason). Only the waqf's admin; RLS checks it again,
// and a refused update changes no rows rather than erroring, so the rows returned are checked.
export async function closeDeadline(_: FormState, fd: FormData): Promise<FormState> {
  const ctx = await waqfContext();
  if (!ctx) return { status: "error", message: "اختر وقفاً محدداً أولاً" };
  if (!ctx.isPlatformAdmin && ctx.profile?.role !== "admin") return { status: "error", message: "إقفال المواعيد لمدير الوقف" };
  const id = text(fd, "id", 40);
  const action = text(fd, "action", 10);
  let patch: Record<string, string>;
  if (action === "file") {
    const filedOn = date(fd, "filed_on");
    const ref = text(fd, "filing_ref", 80);
    if (!filedOn) return { status: "error", message: "حدد تاريخ الرفع للهيئة" };
    if (filedOn > today()) return { status: "error", message: "تاريخ الرفع في المستقبل" };
    if (ref.length < 2) return { status: "error", message: "اكتب رقم الإيداع أو مرجع الرد في بوابة الهيئة" };
    patch = { status: "filed", filed_on: filedOn, filing_ref: ref };
  } else if (action === "cancel") {
    const reason = text(fd, "cancelled_reason", 500);
    if (reason.length < 3) return { status: "error", message: "اكتب سبب الإلغاء" };
    patch = { status: "cancelled", cancelled_reason: reason };
  } else return { status: "error", message: "إجراء غير معروف" };
  const { data, error } = await ctx.supabase.from("gaw_deadlines").update(patch).eq("id", id).eq("waqf_id", ctx.waqfId).eq("status", "open").select("id");
  if (error) return { status: "error", message: error.message.includes("check") ? "تاريخ الرفع قبل فتح الموعد" : "تعذّر الحفظ" };
  if (!data?.length) return { status: "error", message: "الموعد مقفل أو لا تملك صلاحية إقفاله" };
  return refresh(action === "file" ? "سُجّل الرفع للهيئة" : "أُلغي الموعد");
}
