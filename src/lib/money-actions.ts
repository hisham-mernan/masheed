"use server";

import { revalidatePath } from "next/cache";
import { getAccountContext } from "@/lib/account";
import type { FormState } from "@/lib/platform-actions";

const text = (fd: FormData, k: string, max = 2000) => String(fd.get(k) ?? "").trim().slice(0, max);
const toLatin = (s: string) => s.replace(/[٠-٩]/g, (d) => String("٠١٢٣٤٥٦٧٨٩".indexOf(d))).replace(/,/g, "");
const amount = (fd: FormData, k: string) => { const s = toLatin(text(fd, k, 20)); return s === "" ? null : Number(s); };

const MSG: [string, string][] = [
  ["budget_closed", "الميزانية مغلقة، فلا تُعدَّل"],
  ["note_required", "اكتب ملاحظة الإغلاق"],
  ["amount_invalid", "المبلغ غير صحيح"],
  ["date_in_future", "التاريخ في المستقبل"],
  ["investment_exited", "تم التخارج من هذا الاستثمار"],
];
const friendly = (m: string, fallback: string) => MSG.find(([k]) => m.includes(k))?.[1] || fallback;

// RLS lets the waqf's admin or supervisor update; a refused update changes no rows, so rows are checked
async function staff() {
  const ctx = await getAccountContext();
  if (!ctx || (!ctx.isPlatformAdmin && !["admin", "supervisor"].includes(ctx.profile?.role || ""))) return null;
  return ctx;
}

export async function updateBudget(_: FormState, fd: FormData): Promise<FormState> {
  const ctx = await staff();
  if (!ctx) return { status: "error", message: "التعديل للمدير والمشرف" };
  const step = text(fd, "step", 10);
  let patch: Record<string, unknown>;
  if (step === "close") {
    const note = text(fd, "note", 1000);
    if (note.length < 3) return { status: "error", message: "اكتب ملاحظة الإغلاق" };
    patch = { status: "closed", closed_note: note };
  } else {
    const allocated = amount(fd, "allocated");
    const name = text(fd, "name", 160);
    if (name.length < 2) return { status: "error", message: "اكتب اسم الميزانية" };
    if (allocated === null || !(allocated >= 0)) return { status: "error", message: "المبلغ غير صحيح" };
    patch = { name, allocated, period: text(fd, "period", 80) || null };
  }
  const { data, error } = await ctx.supabase.from("budgets").update(patch).eq("id", text(fd, "id", 40)).select("id");
  if (error || !data?.length) return { status: "error", message: friendly(error?.message || "", "تعذّر الحفظ") };
  revalidatePath("/dashboard/finance/budgets");
  return { status: "ok", message: step === "close" ? "أُغلقت الميزانية" : "حُفظت" };
}

export async function updateInvestment(_: FormState, fd: FormData): Promise<FormState> {
  const ctx = await staff();
  if (!ctx) return { status: "error", message: "التعديل للمدير والمشرف" };
  const valuation = amount(fd, "valuation");
  const expected = amount(fd, "expected_return");
  const date = text(fd, "valuation_date", 10);
  const risk = text(fd, "risk_level", 10);
  if (valuation === null || !(valuation >= 0)) return { status: "error", message: "القيمة غير صحيحة" };
  if (expected !== null && !(expected >= -100 && expected <= 100)) return { status: "error", message: "العائد المتوقع نسبة بين -100 و100" };
  if (date && !/^\d{4}-\d{2}-\d{2}$/.test(date)) return { status: "error", message: "تاريخ غير صحيح" };
  if (!["low", "medium", "high"].includes(risk)) return { status: "error", message: "اختر مستوى المخاطر" };
  const { data, error } = await ctx.supabase.from("investments").update({
    valuation, valuation_date: date || null, expected_return: expected, risk_level: risk,
  }).eq("id", text(fd, "id", 40)).select("id");
  if (error || !data?.length) return { status: "error", message: friendly(error?.message || "", "تعذّر الحفظ") };
  revalidatePath("/dashboard/investments");
  return { status: "ok", message: "حُفظ" };
}
