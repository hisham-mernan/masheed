"use server";

import { revalidatePath } from "next/cache";
import { getAccountContext } from "@/lib/account";
import type { FormState } from "@/lib/platform-actions";

// The consultants list is internal: only Masheed's platform admins manage it (migration 34)
const TYPES = ["sharia", "legal", "financial", "technical"];
const text = (fd: FormData, k: string, max = 2000) => String(fd.get(k) ?? "").trim().slice(0, max);
const toLatin = (s: string) => s.replace(/[٠-٩]/g, (d) => String("٠١٢٣٤٥٦٧٨٩".indexOf(d)));

async function platformAdmin() {
  const ctx = await getAccountContext();
  return ctx?.isPlatformAdmin ? ctx : null;
}
const done = (message: string): FormState => {
  revalidatePath("/dashboard/admin/experts");
  revalidatePath("/dashboard/admin/bookings");
  return { status: "ok", message };
};

export async function saveExpert(_: FormState, fd: FormData): Promise<FormState> {
  const ctx = await platformAdmin();
  if (!ctx) return { status: "error", message: "لمدير المنصة فقط" };
  const name = text(fd, "name", 160), type = text(fd, "type", 20);
  if (name.length < 2) return { status: "error", message: "اكتب اسم المستشار" };
  if (!TYPES.includes(type)) return { status: "error", message: "اختر التخصص" };
  const row = { name, type, specialty: text(fd, "specialty", 300) || null, bio: text(fd, "bio", 2000) || null };
  const id = text(fd, "id", 40);
  const { data, error } = id
    ? await ctx.supabase.from("experts").update(row).eq("id", id).select("id")
    : await ctx.supabase.from("experts").insert({ ...row, available: true }).select("id");
  if (error || !data?.length) return { status: "error", message: "تعذّر الحفظ" };
  return done(id ? "حُفظ" : "أُضيف المستشار بأوقات عمل افتراضية (الأحد–الخميس 9–5)");
}

export async function setExpertAvailable(_: FormState, fd: FormData): Promise<FormState> {
  const ctx = await platformAdmin();
  if (!ctx) return { status: "error", message: "لمدير المنصة فقط" };
  const available = text(fd, "available", 5) === "true";
  const { data, error } = await ctx.supabase.from("experts").update({ available }).eq("id", text(fd, "id", 40)).select("id");
  if (error || !data?.length) return { status: "error", message: "تعذّر الحفظ" };
  return done(available ? "عاد المستشار متاحاً للتعيين" : "أُوقف المستشار: لا يُعيَّن ولا تُحسب أوقاته في المواعيد المتاحة");
}

// One range per day, written "09:00-17:00"; empty means the day is off. Replaces the expert's hours.
export async function saveAvailability(_: FormState, fd: FormData): Promise<FormState> {
  const ctx = await platformAdmin();
  if (!ctx) return { status: "error", message: "لمدير المنصة فقط" };
  const expertId = text(fd, "id", 40);
  const rows: { expert_id: string; weekday: number; start_time: string; end_time: string }[] = [];
  for (let d = 0; d <= 6; d++) {
    const v = toLatin(text(fd, `d${d}`, 20)).replace(/\s/g, "").replace(/[–—]/g, "-");
    if (!v) continue;
    const m = v.match(/^(\d{1,2}):(\d{2})-(\d{1,2}):(\d{2})$/);
    const start = m && Number(m[1]) * 60 + Number(m[2]), end = m && Number(m[3]) * 60 + Number(m[4]);
    if (!m || start === null || end === null || Number(m[2]) > 59 || Number(m[4]) > 59 || end > 24 * 60 || end <= start) {
      return { status: "error", message: `صيغة الوقت غير صحيحة في ${DAYS[d]}. اكتبها مثل 09:00-17:00` };
    }
    const hm = (x: number) => `${String(Math.floor(x / 60)).padStart(2, "0")}:${String(x % 60).padStart(2, "0")}`;
    rows.push({ expert_id: expertId, weekday: d, start_time: hm(start), end_time: end === 24 * 60 ? "23:59" : hm(end) });
  }
  const { error: delErr } = await ctx.supabase.from("expert_availability").delete().eq("expert_id", expertId);
  if (delErr) return { status: "error", message: "تعذّر الحفظ" };
  if (rows.length) {
    const { error } = await ctx.supabase.from("expert_availability").insert(rows);
    if (error) return { status: "error", message: "تعذّر الحفظ" };
  }
  return done(rows.length ? "حُفظت أوقات العمل" : "لا أوقات عمل: لن يُعيَّن في أي موعد");
}

const DAYS = ["الأحد", "الإثنين", "الثلاثاء", "الأربعاء", "الخميس", "الجمعة", "السبت"];
