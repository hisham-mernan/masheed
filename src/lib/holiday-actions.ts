"use server";

import { revalidatePath } from "next/cache";
import { getAccountContext } from "@/lib/account";
import type { FormState } from "@/lib/platform-actions";

const text = (fd: FormData, k: string, max = 200) => String(fd.get(k) ?? "").trim().slice(0, max);

// Official holidays are entered by Masheed's platform admins (the database checks it too)
export async function addHoliday(_: FormState, fd: FormData): Promise<FormState> {
  const ctx = await getAccountContext();
  if (!ctx?.isPlatformAdmin) return { status: "error", message: "لمدير المنصة فقط" };
  const day = text(fd, "day", 10), name = text(fd, "name", 120);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) return { status: "error", message: "اختر التاريخ" };
  if (name.length < 2) return { status: "error", message: "اكتب المناسبة" };
  const { error } = await ctx.supabase.from("official_holidays").insert({ day, name });
  if (error) return { status: "error", message: error.code === "23505" ? "هذا اليوم مسجل من قبل" : "تعذّر الحفظ" };
  revalidatePath("/dashboard/admin/holidays");
  return { status: "ok", message: "أُضيف اليوم" };
}

// Only an upcoming day can be removed; past ones explain deadlines already worked out
export async function removeHoliday(_: FormState, fd: FormData): Promise<FormState> {
  const ctx = await getAccountContext();
  if (!ctx?.isPlatformAdmin) return { status: "error", message: "لمدير المنصة فقط" };
  const day = text(fd, "day", 10);
  const today = new Date(Date.now() + 3 * 3600_000).toISOString().slice(0, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(day) || day < today) return { status: "error", message: "لا يُحذف يوم مضى" };
  const { data, error } = await ctx.supabase.from("official_holidays").delete().eq("day", day).select("day");
  if (error || !data?.length) return { status: "error", message: "تعذّر الحذف" };
  revalidatePath("/dashboard/admin/holidays");
  return { status: "ok", message: "حُذف" };
}
