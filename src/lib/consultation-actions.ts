"use server";

import { revalidatePath } from "next/cache";
import { getAccountContext } from "@/lib/account";
import type { FormState } from "@/lib/platform-actions";

// Close a consultation with the advice given. The database sets who and when, requires the
// advice, and keeps an answered consultation as it is (migration 33).
export async function answerConsultation(_: FormState, fd: FormData): Promise<FormState> {
  const ctx = await getAccountContext();
  if (!ctx || (!ctx.isPlatformAdmin && !["admin", "supervisor"].includes(ctx.profile?.role || ""))) {
    return { status: "error", message: "التسجيل للمدير والمشرف" };
  }
  const advice = String(fd.get("advice") ?? "").trim().slice(0, 8000);
  const by = String(fd.get("advice_by") ?? "").trim().slice(0, 160);
  if (advice.length < 3) return { status: "error", message: "اكتب الرأي أو التوصية" };
  const { data, error } = await ctx.supabase.from("consultations")
    .update({ status: "resolved", advice, advice_by: by || null })
    .eq("id", String(fd.get("id") ?? "").slice(0, 40)).select("id");
  if (error || !data?.length) {
    return { status: "error", message: error?.message.includes("consultation_answered") ? "سُجّل الرأي من قبل" : "تعذّر الحفظ" };
  }
  revalidatePath("/dashboard/consultancy");
  return { status: "ok", message: "حُفظ الرأي وأُغلقت الاستشارة" };
}
