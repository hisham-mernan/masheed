"use server";

import { revalidatePath } from "next/cache";
import { getAccountContext } from "@/lib/account";
import type { FormState } from "@/lib/platform-actions";

const text = (fd: FormData, k: string, max = 4000) => String(fd.get(k) ?? "").trim().slice(0, max);
const date = (fd: FormData, k: string) => (/^\d{4}-\d{2}-\d{2}$/.test(text(fd, k, 10)) ? text(fd, k, 10) : null);

const MSG: [string, string][] = [
  ["target_in_past", "الموعد المستهدف يجب أن يكون بعد اليوم"],
  ["asset_sold", "الأصل مباع ولا يحتاج خطة"],
  ["duplicate", "للأصل خطة قائمة؛ أقفلها قبل فتح خطة جديدة"],
  ["decision_other_waqf", "القرار لا يخص هذا الوقف"],
  ["plan_closed", "الخطة مقفلة"],
  ["date_in_future", "التاريخ في المستقبل"],
  ["outcome_required", "اكتب نتيجة الخطة"],
  ["row-level security", "هذا الإجراء للمدير والمشرف"],
];
const friendly = (m: string, fallback: string) => MSG.find(([k]) => m.includes(k))?.[1] || fallback;

// The database checks the role and the asset's waqf again
async function staff() {
  const ctx = await getAccountContext();
  if (!ctx) return null;
  if (!ctx.isPlatformAdmin && !["admin", "supervisor"].includes(ctx.profile?.role || "")) return null;
  return ctx;
}

export async function addRevivalPlan(_: FormState, fd: FormData): Promise<FormState> {
  const ctx = await staff();
  if (!ctx) return { status: "error", message: "هذا الإجراء للمدير والمشرف" };
  const assetId = text(fd, "asset_id", 40);
  const kind = text(fd, "kind", 12);
  const plan = text(fd, "plan", 4000);
  const target = date(fd, "target_date");
  if (!["lease", "develop", "substitute", "invest", "other"].includes(kind)) return { status: "error", message: "اختر طريقة الإحياء" };
  if (plan.length < 10) return { status: "error", message: "اكتب الخطة: ما سيُفعل ومن يتولاه" };
  if (!target) return { status: "error", message: "حدد الموعد المستهدف" };
  const { error } = await ctx.supabase.from("asset_revival_plans").insert({
    asset_id: assetId, waqf_id: ctx.profile?.waqf_id, kind, plan, target_date: target, decision_id: text(fd, "decision_id", 40) || null,
  });
  if (error) return { status: "error", message: friendly(error.message, "تعذّر حفظ الخطة") };
  revalidatePath(`/dashboard/assets/${assetId}`);
  revalidatePath("/dashboard/compliance/rules");
  return { status: "ok", message: "سُجّلت خطة الإحياء" };
}

// step: progress | completed | abandoned
export async function updateRevivalPlan(_: FormState, fd: FormData): Promise<FormState> {
  const ctx = await staff();
  if (!ctx) return { status: "error", message: "هذا الإجراء للمدير والمشرف" };
  const step = text(fd, "step", 12);
  const note = text(fd, "note", 2000);
  if (note.length < 3) return { status: "error", message: "اكتب الملاحظة" };
  const today = new Date(Date.now() + 3 * 3600_000).toISOString().slice(0, 10);
  const patch = step === "progress" ? { progress_note: note, progress_on: today }
    : ["completed", "abandoned"].includes(step) ? { status: step, outcome_note: note } : null;
  if (!patch) return { status: "error", message: "إجراء غير معروف" };
  const { data, error } = await ctx.supabase.from("asset_revival_plans").update(patch).eq("id", text(fd, "id", 40)).select("asset_id");
  if (error || !data?.length) return { status: "error", message: friendly(error?.message || "", "تعذّر الحفظ") };
  revalidatePath(`/dashboard/assets/${data[0].asset_id}`);
  revalidatePath("/dashboard/compliance/rules");
  return { status: "ok", message: step === "progress" ? "سُجّل التقدم" : "أُقفلت الخطة" };
}
