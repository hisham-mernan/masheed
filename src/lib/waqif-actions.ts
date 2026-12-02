"use server";

import { revalidatePath } from "next/cache";
import { getAccountContext } from "@/lib/account";
import type { FormState } from "@/lib/platform-actions";

const text = (fd: FormData, k: string, max = 4000) => String(fd.get(k) ?? "").trim().slice(0, max);

// Edit a founder's record, or mark them deceased. The name stays as first recorded; the
// audit log keeps every earlier version. RLS lets the waqf's admin or supervisor update.
export async function updateWaqif(_: FormState, fd: FormData): Promise<FormState> {
  const ctx = await getAccountContext();
  if (!ctx) return { status: "error", message: "سجّل الدخول أولاً" };
  if (!ctx.isPlatformAdmin && !["admin", "supervisor"].includes(ctx.profile?.role || "")) return { status: "error", message: "التعديل للمدير والمشرف" };
  const status = text(fd, "status", 12);
  const birth = text(fd, "birth_date", 10);
  if (!["active", "deceased"].includes(status)) return { status: "error", message: "اختر الحالة" };
  if (birth && !/^\d{4}-\d{2}-\d{2}$/.test(birth)) return { status: "error", message: "تاريخ غير صحيح" };
  const { data, error } = await ctx.supabase.from("waqifs").update({
    nationality: text(fd, "nationality", 60) || null,
    national_id: text(fd, "national_id", 30) || null,
    birth_date: birth || null,
    relationship: text(fd, "relationship", 160) || null,
    biography: text(fd, "biography", 4000) || null,
    status,
  }).eq("id", text(fd, "id", 40)).select("id");
  if (error || !data?.length) return { status: "error", message: "تعذّر الحفظ" };
  revalidatePath("/dashboard/waqifs");
  return { status: "ok", message: "حُفظ" };
}
