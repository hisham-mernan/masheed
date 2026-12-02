import { createAdminClient } from "@/lib/supabase/admin";
import { claimSend, emailEnabled, emailsOf, finishSend, layout, sendEmail, systemLink, type Sent } from "@/lib/email";

// Messages sent when something happens in the app. Each one is best-effort: a failed email
// never fails the action that triggered it.

export async function sendBeneficiaryInvite(email: string, link: string, waqfName: string): Promise<Sent> {
  if (!emailEnabled()) return "skipped";
  const { html, text } = layout("دعوة إلى بوابة المستفيد", [
    `دعتك إدارة ${waqfName} إلى بوابة المستفيد في نظام مَشيد، لتتابع حصتك وتوزيعاتك وترسل استفساراتك وطلباتك.`,
    "أنشئ دخولك بهذا البريد نفسه. الرابط صالح 7 أيام ويعمل مرة واحدة.",
  ], { label: "إنشاء الدخول", href: link });
  return sendEmail([email], "دعوة إلى بوابة المستفيد", html, text);
}

// The beneficiary hears that their request was answered; the reply itself stays in the portal
export async function notifyRequestAnswered(requestId: string) {
  if (!emailEnabled()) return;
  try {
    const db = createAdminClient();
    const { data: r } = await db.from("beneficiary_requests").select("id, waqf_id, beneficiary_id, subject, status").eq("id", requestId).single();
    if (!r || r.status === "open") return;
    const { data: p } = await db.from("profiles").select("id").eq("beneficiary_id", r.beneficiary_id).maybeSingle();
    if (!p) return;
    const row = { waqf_id: r.waqf_id, kind: "request_answered", ref_id: r.id };
    if (!(await claimSend(db, row))) return;
    const to = await emailsOf(db, [p.id]);
    const { html, text } = layout("وصلك رد على طلبك", [
      `ردت إدارة الوقف على طلبك "${r.subject}".`,
      "اطّلع على الرد في بوابة المستفيد.",
    ], { label: "فتح البوابة", href: systemLink("/portal") });
    await finishSend(db, row, await sendEmail(to, "وصلك رد على طلبك", html, text), to.length);
  } catch (e) {
    console.error("notifyRequestAnswered", (e as Error).message);
  }
}
