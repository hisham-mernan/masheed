import { createAdminClient } from "@/lib/supabase/admin";

// Email through Resend's HTTP API. Switched off until RESEND_API_KEY is set: sendEmail then
// returns "skipped" and the app carries on (links stay visible on screen as before).
const FROM = process.env.EMAIL_FROM || "مَشيد <no-reply@masheedwaqf.com>";
const SYSTEM_URL = process.env.NEXT_PUBLIC_SYSTEM_URL || "https://system.masheedwaqf.com";

export const emailEnabled = () => !!process.env.RESEND_API_KEY;

export type Sent = "sent" | "skipped" | "failed";

export async function sendEmail(to: string[], subject: string, html: string, text: string): Promise<Sent> {
  const key = process.env.RESEND_API_KEY;
  const list = [...new Set(to.filter((x) => /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(x)))];
  if (!key || !list.length) return "skipped";
  try {
    // One message per recipient so addresses are never shown to each other
    const results = await Promise.all(list.map((addr) => fetch("https://api.resend.com/emails", {
      method: "POST",
      headers: { Authorization: `Bearer ${key}`, "Content-Type": "application/json" },
      body: JSON.stringify({ from: FROM, to: [addr], subject, html, text }),
    })));
    return results.every((r) => r.ok) ? "sent" : "failed";
  } catch {
    return "failed";
  }
}

const esc = (s: string) => s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]!));

// One RTL layout for every message. Bodies hold no personal data beyond the recipient's
// own context: details stay in the system, behind sign-in.
export function layout(title: string, lines: string[], action?: { label: string; href: string }) {
  const body = lines.map((l) => `<p style="margin:0 0 12px;line-height:1.8">${esc(l)}</p>`).join("");
  const button = action
    ? `<p style="margin:20px 0"><a href="${esc(action.href)}" style="background:#8561AD;color:#fff;text-decoration:none;padding:10px 20px;border-radius:8px;display:inline-block;font-weight:700">${esc(action.label)}</a></p>`
    : "";
  const html = `<!doctype html><html dir="rtl" lang="ar"><body style="margin:0;background:#F7F5FA;font-family:Tahoma,Arial,sans-serif;color:#1F1A2E">
<div style="max-width:560px;margin:0 auto;padding:24px 16px">
<div style="background:#fff;border:1px solid #E7E2EF;border-radius:12px;padding:24px">
<p style="margin:0 0 16px;color:#8561AD;font-weight:700">مَشيد</p>
<h1 style="font-size:20px;margin:0 0 16px">${esc(title)}</h1>${body}${button}
</div>
<p style="font-size:12px;color:#6B6478;margin:16px 4px">رسالة آلية من نظام مَشيد؛ لا تُقرأ الردود على هذا البريد.</p>
</div></body></html>`;
  const text = [title, "", ...lines, ...(action ? ["", `${action.label}: ${action.href}`] : []), "", "رسالة آلية من نظام مَشيد؛ لا تُقرأ الردود على هذا البريد."].join("\n");
  return { html, text };
}

export const systemLink = (path: string) => SYSTEM_URL.replace(/\/$/, "") + path;

type Admin = ReturnType<typeof createAdminClient>;

// Emails of users by id (auth.users is reachable only with the secret key)
export async function emailsOf(db: Admin, ids: string[]) {
  const out: string[] = [];
  for (const id of [...new Set(ids)]) {
    const { data } = await db.auth.admin.getUserById(id);
    if (data?.user?.email) out.push(data.user.email);
  }
  return out;
}

// Record a send once per item and stage; returns false when it was already recorded
export async function claimSend(db: Admin, row: { waqf_id: string | null; kind: string; ref_id: string; stage?: string }) {
  const { error } = await db.from("email_log").insert({ ...row, stage: row.stage || "once", status: "skipped" });
  return !error;
}

export async function finishSend(db: Admin, row: { kind: string; ref_id: string; stage?: string }, status: Sent, recipients: number) {
  await db.from("email_log").update({ status, recipients }).eq("kind", row.kind).eq("ref_id", row.ref_id).eq("stage", row.stage || "once");
}
