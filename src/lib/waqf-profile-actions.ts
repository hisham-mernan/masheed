"use server";

import { cookies } from "next/headers";
import { revalidatePath } from "next/cache";
import { getAccountContext } from "@/lib/account";
import type { FormState } from "@/lib/platform-actions";
import { assetsTotal, computedTier, isBelowComputed } from "@/lib/compliance/tier";

const toLatin = (s: string) => s.replace(/[٠-٩]/g, (d) => String("٠١٢٣٤٥٦٧٨٩".indexOf(d)));
const text = (fd: FormData, k: string, max = 4000) => String(fd.get(k) ?? "").trim().slice(0, max);
const opt = (fd: FormData, k: string, max?: number) => text(fd, k, max) || null;
const date = (fd: FormData, k: string) => (/^\d{4}-\d{2}-\d{2}$/.test(text(fd, k, 10)) ? text(fd, k, 10) : null);

// The waqf being edited (a platform admin's selected waqf, else the user's own) — admins only;
// the database checks the same rule again (is_waqf_admin).
async function requireWaqfAdmin() {
  const ctx = await getAccountContext();
  if (!ctx) return { error: "سجّل الدخول أولاً" } as const;
  let waqfId = ctx.profile?.waqf_id as string | null;
  if (ctx.isPlatformAdmin) {
    const sel = (await cookies()).get("masheed_waqf")?.value;
    if (sel && sel !== "all") waqfId = sel;
  }
  if (!waqfId) return { error: "اختر وقفاً محدداً أولاً" } as const;
  if (!ctx.isPlatformAdmin && ctx.profile?.role !== "admin") return { error: "ملف الوقف يعدّله مدير الوقف فقط" } as const;
  return { supabase: ctx.supabase, waqfId } as const;
}

const done = (message: string): FormState => {
  revalidatePath("/dashboard/settings");
  return { status: "ok", message };
};

export async function saveWaqfProfile(_: FormState, fd: FormData): Promise<FormState> {
  const ctx = await requireWaqfAdmin();
  if ("error" in ctx) return { status: "error", message: ctx.error };
  const name = text(fd, "name", 160);
  const shares = Number(toLatin(text(fd, "total_shares", 12)));
  const type = text(fd, "type", 20);
  const tier = text(fd, "size_tier", 20);
  const errors: Record<string, string> = {};
  if (name.length < 2) errors.name = "اكتب اسم الوقف";
  if (!Number.isInteger(shares) || shares < 0) errors.total_shares = "عدد صحيح";
  if (!["khairi", "ahli", "mushtarak"].includes(type)) errors.type = "اختر نوع الوقف";
  if (tier && !["large", "medium", "small", "direct_use"].includes(tier)) errors.size_tier = "اختر فئة الحجم";
  const registered = date(fd, "gaw_registered_at"), expires = date(fd, "gaw_certificate_expires"), deedDate = date(fd, "deed_date");
  if (registered && expires && expires < registered) errors.gaw_certificate_expires = "قبل تاريخ التسجيل";
  if (tier && !errors.size_tier) {
    const { data: assets } = await ctx.supabase.from("assets").select("valuation, status").eq("waqf_id", ctx.waqfId);
    if (isBelowComputed(tier, computedTier(assetsTotal(assets || [])))) {
      errors.size_tier = "أقل من الفئة المحسوبة من قيمة الأصول. اختر الفئة نفسها أو أعلى، أو «غير محددة».";
    }
  }
  if (Object.keys(errors).length) return { status: "error", errors, message: "راجع الحقول المظللة." };

  const { error } = await ctx.supabase.from("waqfs").update({
    name, total_shares: shares, type, size_tier: tier || null,
    registration_number: opt(fd, "registration_number", 60), gaw_registered_at: registered, gaw_certificate_expires: expires,
    deed_number: opt(fd, "deed_number", 60), deed_date: deedDate, deed_court: opt(fd, "deed_court", 120),
    purposes: opt(fd, "purposes", 4000), description: opt(fd, "description", 2000),
  }).eq("id", ctx.waqfId);
  if (error) return { status: "error", message: error.message.includes("total_below_assigned") ? "إجمالي الأسهم أقل من أسهم المستفيدين المسجلة. خفّض أسهم المستفيدين أولاً." : "تعذّر حفظ ملف الوقف." };
  revalidatePath("/dashboard", "layout");
  return done("حُفظ ملف الوقف");
}

export async function addNazir(_: FormState, fd: FormData): Promise<FormState> {
  const ctx = await requireWaqfAdmin();
  if ("error" in ctx) return { status: "error", message: ctx.error };
  const fullName = text(fd, "full_name", 160);
  const nid = toLatin(text(fd, "national_id", 20));
  if (fullName.length < 2) return { status: "error", message: "اكتب اسم الناظر" };
  if (nid && !/^[0-9]{10}$/.test(nid)) return { status: "error", message: "رقم الهوية أو السجل 10 أرقام" };
  const { error } = await ctx.supabase.from("waqf_nazirs").insert({
    waqf_id: ctx.waqfId, full_name: fullName, kind: text(fd, "kind", 20) === "entity" ? "entity" : "individual",
    national_id: nid || null, nationality: opt(fd, "nationality", 60), saudi_resident: text(fd, "saudi_resident", 5) !== "no",
    appointment_court: opt(fd, "appointment_court", 120), appointment_ref: opt(fd, "appointment_ref", 60),
    appointed_at: date(fd, "appointed_at"), term_ends: date(fd, "term_ends"),
    powers: opt(fd, "powers", 2000), fee_basis: opt(fd, "fee_basis", 500),
  });
  if (error) return { status: "error", message: error.message.includes("check") ? "تحقق من التواريخ ورقم الهوية." : "تعذّر إضافة الناظر." };
  return done("أُضيف الناظر");
}

export async function endNazir(id: string) {
  const ctx = await requireWaqfAdmin();
  if ("error" in ctx) return { error: ctx.error };
  const { error } = await ctx.supabase.from("waqf_nazirs").update({ status: "ended", ended_at: new Date().toISOString().slice(0, 10) })
    .eq("id", id).eq("waqf_id", ctx.waqfId).eq("status", "active");
  if (error) return { error: "تعذّر إنهاء النظارة" };
  revalidatePath("/dashboard/settings");
  return { success: true };
}

export async function addBankAccount(_: FormState, fd: FormData): Promise<FormState> {
  const ctx = await requireWaqfAdmin();
  if ("error" in ctx) return { status: "error", message: ctx.error };
  const iban = toLatin(text(fd, "iban", 40)).replace(/\s+/g, "").toUpperCase();
  if (!/^SA[0-9]{22}$/.test(iban)) return { status: "error", message: "الآيبان السعودي يبدأ بـ SA ويتبعه 22 رقماً" };
  const bank = text(fd, "bank_name", 80), holder = text(fd, "account_name", 160);
  if (bank.length < 2 || holder.length < 2) return { status: "error", message: "اكتب اسم البنك واسم صاحب الحساب" };
  const purpose = text(fd, "purpose", 20);
  const { error } = await ctx.supabase.from("waqf_bank_accounts").insert({
    waqf_id: ctx.waqfId, bank_name: bank, account_name: holder, iban,
    purpose: ["main", "fundraising", "other"].includes(purpose) ? purpose : "main", opened_at: date(fd, "opened_at"),
  });
  if (error) return { status: "error", message: error.code === "23505" ? "هذا الحساب مسجّل مسبقاً" : "تعذّر إضافة الحساب." };
  return done("أُضيف الحساب البنكي");
}

export async function closeBankAccount(id: string) {
  const ctx = await requireWaqfAdmin();
  if ("error" in ctx) return { error: ctx.error };
  const { error } = await ctx.supabase.from("waqf_bank_accounts").update({ status: "closed", closed_at: new Date().toISOString().slice(0, 10) })
    .eq("id", id).eq("waqf_id", ctx.waqfId).eq("status", "active");
  if (error) return { error: "تعذّر إغلاق الحساب" };
  revalidatePath("/dashboard/settings");
  return { success: true };
}

// Related parties: relatives of the nazirs and board members to the 4th degree, and their companies.
// Up to the 2nd degree (and companies) of a nazir is R23; 3rd–4th degree and board members is G17 (migration 37)
export async function addRelatedParty(_: FormState, fd: FormData): Promise<FormState> {
  const ctx = await requireWaqfAdmin();
  if ("error" in ctx) return { status: "error", message: ctx.error };
  const fullName = text(fd, "full_name", 160);
  const relation = text(fd, "relation", 80);
  const idNumber = toLatin(text(fd, "id_number", 20));
  const degree = text(fd, "degree", 1);
  if (fullName.length < 2 || relation.length < 2) return { status: "error", message: "اكتب الاسم وصلة القرابة" };
  if (!/^[0-4]$/.test(degree)) return { status: "error", message: "اختر درجة القرابة" };
  if (idNumber && !/^[0-9]{10}$/.test(idNumber)) return { status: "error", message: "رقم الهوية أو السجل 10 أرقام" };
  const [kind, personId] = text(fd, "person", 50).split(":");
  if (!personId || !["n", "b"].includes(kind)) return { status: "error", message: "اختر الناظر أو العضو المرتبط" };
  const { error } = await ctx.supabase.from("waqf_related_parties").insert({
    waqf_id: ctx.waqfId, full_name: fullName, relation, degree: Number(degree), id_number: idNumber || null,
    nazir_id: kind === "n" ? personId : null, board_member_id: kind === "b" ? personId : null,
  });
  if (error) return { status: "error", message: "تعذّر إضافة الطرف." };
  return done("أُضيف الطرف ذو العلاقة");
}

export async function removeRelatedParty(id: string) {
  const ctx = await requireWaqfAdmin();
  if ("error" in ctx) return { error: ctx.error };
  const { error } = await ctx.supabase.from("waqf_related_parties").update({ status: "removed" })
    .eq("id", id).eq("waqf_id", ctx.waqfId).eq("status", "active");
  if (error) return { error: "تعذّر الإزالة" };
  revalidatePath("/dashboard/settings");
  return { success: true };
}

// ── Deed: purposes, founder's conditions, amendments and the yearly condition log ──
const CATEGORIES = ["distribution", "nazirship", "investment", "asset", "beneficiary", "other"];
const deedDone = (message: string): FormState => {
  revalidatePath("/dashboard/deed");
  revalidatePath("/dashboard/compliance/rules");
  return { status: "ok", message };
};

export async function saveDeedSchedule(_: FormState, fd: FormData): Promise<FormState> {
  const ctx = await requireWaqfAdmin();
  if ("error" in ctx) return { status: "error", message: ctx.error };
  const month = Number(text(fd, "fiscal_year_end_month", 2)), after = Number(text(fd, "distribution_months", 2));
  if (!(month >= 1 && month <= 12) || !(after >= 1 && after <= 12)) return { status: "error", message: "اختر الشهر والمدة" };
  const { error } = await ctx.supabase.from("waqfs").update({ fiscal_year_end_month: month, distribution_months: after }).eq("id", ctx.waqfId);
  if (error) return { status: "error", message: "تعذّر الحفظ" };
  return deedDone("حُفظت السنة المالية وموعد التوزيع");
}

export async function addPurpose(_: FormState, fd: FormData): Promise<FormState> {
  const ctx = await requireWaqfAdmin();
  if ("error" in ctx) return { status: "error", message: ctx.error };
  const name = text(fd, "name", 80);
  const pctRaw = toLatin(text(fd, "share_pct", 10));
  const pct = pctRaw ? Number(pctRaw) : null;
  if (name.length < 2) return { status: "error", message: "اكتب اسم المصرف كما في الصك" };
  if (pct !== null && !(pct > 0 && pct <= 100)) return { status: "error", message: "النسبة بين 0 و100" };
  if (pct !== null) {
    const { data: rows } = await ctx.supabase.from("waqf_purposes").select("share_pct").eq("waqf_id", ctx.waqfId).eq("status", "active");
    const used = (rows || []).reduce((s, r) => s + Number(r.share_pct || 0), 0);
    if (used + pct > 100.001) return { status: "error", message: `مجموع النسب سيتجاوز 100% (المستخدم ${used}%)` };
  }
  const { error } = await ctx.supabase.from("waqf_purposes").insert({ waqf_id: ctx.waqfId, name, share_pct: pct, description: opt(fd, "description", 1000) });
  if (error) return { status: "error", message: error.code === "23505" ? "يوجد مصرف بهذا الاسم" : "تعذّر إضافة المصرف" };
  return deedDone("أُضيف المصرف");
}

export async function removePurpose(id: string) {
  const ctx = await requireWaqfAdmin();
  if ("error" in ctx) return { error: ctx.error };
  const { error } = await ctx.supabase.from("waqf_purposes").update({ status: "removed" }).eq("id", id).eq("waqf_id", ctx.waqfId);
  if (error) return { error: "تعذّرت الإزالة" };
  revalidatePath("/dashboard/deed");
  return { success: true };
}

export async function addCondition(_: FormState, fd: FormData): Promise<FormState> {
  const ctx = await requireWaqfAdmin();
  if ("error" in ctx) return { status: "error", message: ctx.error };
  const clause = Number(toLatin(text(fd, "clause_no", 4)));
  const body = text(fd, "text", 2000);
  const category = text(fd, "category", 20);
  if (!Number.isInteger(clause) || clause < 1) return { status: "error", message: "رقم البند عدد صحيح" };
  if (body.length < 5) return { status: "error", message: "اكتب نص الشرط كما في الصك" };
  if (!CATEGORIES.includes(category)) return { status: "error", message: "اختر نوع الشرط" };
  const { error } = await ctx.supabase.from("waqf_conditions").insert({ waqf_id: ctx.waqfId, clause_no: clause, text: body, category });
  if (error) return { status: "error", message: error.code === "23505" ? "يوجد بند بهذا الرقم" : "تعذّر إضافة الشرط" };
  return deedDone("أُضيف الشرط");
}

export async function removeCondition(id: string) {
  const ctx = await requireWaqfAdmin();
  if ("error" in ctx) return { error: ctx.error };
  const { error } = await ctx.supabase.from("waqf_conditions").update({ status: "removed" }).eq("id", id).eq("waqf_id", ctx.waqfId);
  if (error) return { error: "تعذّرت الإزالة" };
  revalidatePath("/dashboard/deed");
  return { success: true };
}

export async function addAmendment(_: FormState, fd: FormData): Promise<FormState> {
  const ctx = await requireWaqfAdmin();
  if ("error" in ctx) return { status: "error", message: ctx.error };
  const kind = text(fd, "kind", 20), by = text(fd, "decided_by", 10);
  const decidedAt = date(fd, "decided_at"), reason = text(fd, "reason", 2000), courtRef = opt(fd, "court_ref", 60);
  const conditionId = text(fd, "condition_id", 40) || null;
  if (!["amendment", "interpretation", "reconciliation"].includes(kind) || !["founder", "court"].includes(by)) return { status: "error", message: "اختر النوع وجهة القرار" };
  if (!decidedAt) return { status: "error", message: "حدد تاريخ القرار" };
  if (reason.length < 5) return { status: "error", message: "اكتب سبب القرار" };
  if (by === "court" && !courtRef) return { status: "error", message: "قرار المحكمة يحتاج رقمه" };
  const { error } = await ctx.supabase.from("waqf_deed_amendments").insert({
    waqf_id: ctx.waqfId, condition_id: conditionId, kind, decided_by: by, decided_at: decidedAt, reason, court_ref: courtRef, new_deed_ref: opt(fd, "new_deed_ref", 60),
  });
  if (error) return { status: "error", message: "تعذّر تسجيل القرار" };
  // An amended clause is kept for the record and marked as amended; the new wording is added as its own clause
  if (kind === "amendment" && conditionId) {
    await ctx.supabase.from("waqf_conditions").update({ status: "amended" }).eq("id", conditionId).eq("waqf_id", ctx.waqfId).eq("status", "active");
  }
  return deedDone("سُجّل القرار");
}

// One row per active condition for the chosen financial year
export async function saveConditionLog(_: FormState, fd: FormData): Promise<FormState> {
  const ctx = await requireWaqfAdmin();
  if ("error" in ctx) return { status: "error", message: ctx.error };
  const year = Number(text(fd, "fiscal_year", 4));
  if (!(year >= 2000 && year <= 2100)) return { status: "error", message: "سنة غير صالحة" };
  const { data: conditions } = await ctx.supabase.from("waqf_conditions").select("id, clause_no").eq("waqf_id", ctx.waqfId).eq("status", "active");
  const rows = [];
  for (const c of conditions || []) {
    const v = text(fd, `applied_${c.id}`, 5);
    if (!v) continue;
    const applied = v === "yes";
    const reason = opt(fd, `reason_${c.id}`, 2000);
    if (!applied && !reason) return { status: "error", message: `اكتب سبب عدم تطبيق البند ${c.clause_no}` };
    rows.push({ waqf_id: ctx.waqfId, condition_id: c.id, fiscal_year: year, applied, reason, amendment_id: text(fd, `amendment_${c.id}`, 40) || null });
  }
  if (!rows.length) return { status: "error", message: "حدد حالة بند واحد على الأقل" };
  const { error } = await ctx.supabase.from("waqf_condition_log").upsert(rows, { onConflict: "condition_id,fiscal_year" });
  if (error) return { status: "error", message: "تعذّر حفظ السجل" };
  return deedDone(`حُفظ سجل تطبيق الشروط لعام ${year}`);
}
