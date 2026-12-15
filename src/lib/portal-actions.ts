"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { createClient } from "@/lib/supabase/server";
import { siteOrigin } from "@/lib/site-origin";
import type { FormState } from "@/lib/platform-actions";

const text = (fd: FormData, k: string, max = 4000) => String(fd.get(k) ?? "").trim().slice(0, max);
const EMAIL = /^[^@\s]+@[^@\s]+\.[^@\s]+$/;

// A beneficiary creates their login from the invite link. The database checks the code,
// its email and expiry, and links the login to that one beneficiary record.
export async function joinPortal(_: FormState, fd: FormData): Promise<FormState> {
  const values = { name: text(fd, "name", 160), email: text(fd, "email", 254).toLowerCase() };
  const code = text(fd, "code", 64);
  const password = String(fd.get("password") ?? "");
  const errors: Record<string, string> = {};
  if (!/^[0-9a-f]{64}$/.test(code)) return { status: "error", message: "رابط الدعوة غير صحيح. اطلب رابطاً جديداً من إدارة الوقف.", values };
  if (values.name.length < 2) errors.name = "اكتب اسمك";
  if (!EMAIL.test(values.email)) errors.email = "البريد الإلكتروني غير صحيح";
  if (password.length < 8) errors.password = "كلمة المرور 8 أحرف على الأقل";
  if (Object.keys(errors).length) return { status: "error", errors, values };

  const supabase = await createClient();
  const { data, error } = await supabase.auth.signUp({
    email: values.email,
    password,
    options: { data: { full_name: values.name, beneficiary_code: code }, emailRedirectTo: `${await siteOrigin()}/auth/callback?next=/portal` },
  });
  if (error) {
    const taken = /registered|exists/i.test(error.message);
    return {
      status: "error",
      message: taken ? "هذا البريد مسجّل مسبقاً. سجّل الدخول به، أو اطلب دعوة على بريد آخر."
        : "تعذّر إنشاء الدخول. تأكد أن البريد هو نفسه الذي أُرسلت إليه الدعوة، وأن الرابط لم تنته مدته (7 أيام).",
      values,
    };
  }
  if (!data.session) return { status: "ok", message: "أنشأنا دخولك. افتح الرابط المرسل إلى بريدك لتفعيله، ثم سجّل الدخول." };
  redirect("/portal");
}

const KINDS = ["inquiry", "complaint"];

export async function submitRequest(_: FormState, fd: FormData): Promise<FormState> {
  const kind = text(fd, "kind", 20);
  const subject = text(fd, "subject", 200);
  const body = text(fd, "body", 4000);
  if (!KINDS.includes(kind)) return { status: "error", message: "اختر نوع الطلب" };
  if (subject.length < 3) return { status: "error", message: "اكتب عنواناً للطلب" };
  if (body.length < 3) return { status: "error", message: "اكتب تفاصيل الطلب" };
  const supabase = await createClient();
  const { error } = await supabase.from("beneficiary_requests").insert({ kind, subject, body });
  if (error) return { status: "error", message: error.message.includes("too_many_open") ? "لديك 5 طلبات مفتوحة. انتظر الرد على أحدها." : "تعذّر إرسال الطلب" };
  revalidatePath("/portal");
  return { status: "ok", message: "أُرسل طلبك، وسيصلك الرد هنا." };
}

export async function submitDataUpdate(_: FormState, fd: FormData): Promise<FormState> {
  const address = text(fd, "address", 300);
  const iban = text(fd, "iban", 40).replace(/\s/g, "").toUpperCase();
  const note = text(fd, "note", 2000);
  if (!address && !iban) return { status: "error", message: "اكتب العنوان الجديد أو الآيبان الجديد" };
  if (iban && !/^SA[0-9]{22}$/.test(iban)) return { status: "error", message: "الآيبان يبدأ بـ SA ويليه 22 رقماً" };
  const supabase = await createClient();
  const { error } = await supabase.from("beneficiary_requests").insert({
    kind: "data_update",
    subject: iban && address ? "تحديث العنوان والآيبان" : iban ? "تحديث الآيبان" : "تحديث العنوان",
    body: note || "طلب تحديث بيانات",
    proposed: { ...(address ? { address } : {}), ...(iban ? { iban } : {}) },
  });
  if (error) return { status: "error", message: error.message.includes("too_many_open") ? "لديك 5 طلبات مفتوحة. انتظر الرد على أحدها." : "تعذّر إرسال الطلب" };
  revalidatePath("/portal");
  return { status: "ok", message: "أُرسل طلب التحديث. تراجعه إدارة الوقف قبل تطبيقه على سجلك." };
}

export async function portalSignOut() {
  const supabase = await createClient();
  await supabase.auth.signOut();
  redirect("/login");
}
