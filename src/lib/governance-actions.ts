"use server";

import { cookies } from "next/headers";
import { revalidatePath } from "next/cache";
import { getAccountContext } from "@/lib/account";
import type { FormState } from "@/lib/platform-actions";

const text = (fd: FormData, k: string, max = 2000) => String(fd.get(k) ?? "").trim().slice(0, max);
const date = (fd: FormData, k: string) => (/^\d{4}-\d{2}-\d{2}$/.test(text(fd, k, 10)) ? text(fd, k, 10) : null);
const UUID = /^[0-9a-f-]{36}$/;

// The waqf in view and whether the user may act. The database checks the same rules again.
async function ctxFor(adminOnly: boolean) {
  const ctx = await getAccountContext();
  if (!ctx) return { error: "سجّل الدخول أولاً" } as const;
  let waqfId = ctx.profile?.waqf_id as string | null;
  if (ctx.isPlatformAdmin) {
    const sel = (await cookies()).get("masheed_waqf")?.value;
    if (sel && sel !== "all") waqfId = sel;
  }
  if (!waqfId) return { error: "اختر وقفاً محدداً أولاً" } as const;
  const role = ctx.profile?.role || "";
  if (!ctx.isPlatformAdmin && (adminOnly ? role !== "admin" : !["admin", "supervisor"].includes(role))) {
    return { error: adminOnly ? "هذا الإجراء لمدير الوقف" : "هذا الإجراء للمدير والمشرف" } as const;
  }
  return { supabase: ctx.supabase, waqfId } as const;
}

const ERR: [string, string][] = [
  ["meeting_documented", "الاجتماع موثق، فلا يُعدَّل حضوره أو تصويته"],
  ["attendance_missing", "سجّل حضور الأعضاء قبل توثيق الاجتماع"],
  ["decision_closed", "بُتّ في القرار، فلا تُعدَّل أصواته"],
  ["not_present", "لا يصوّت إلا من سُجّل حاضراً في الاجتماع"],
  ["member_inactive", "العضو منتهية عضويته"],
  ["member_other_waqf", "العضو لا يخص هذا الوقف"],
  ["same_person", "لا يعتمد القرار من سجّله (فصل المهام)"],
  ["votes_against", "أغلبية الأصوات ضد القرار، فلا يُعتمد"],
  ["votes_for", "أغلبية الأصوات مع القرار، فلا يُرفض"],
  ["decision_locked", "بُتّ في القرار، فلا يُعدَّل نصه ولا حالته"],
  ["not_approved", "المتابعة للقرارات المعتمدة فقط"],
  ["date_in_future", "التاريخ في المستقبل"],
  ["review_before_implementation", "المراجعة بعد التنفيذ وفي تاريخ لاحق له"],
  ["duplicate", "سُجّل إقرار لهذا العضو عن هذه السنة"],
  ["minutes_missing", "أرفق المحضر الموقّع واكتب تاريخ توقيعه ومن وقّعه"],
  ["minutes_date_invalid", "تاريخ التوقيع بين تاريخ الاجتماع واليوم"],
  ["minutes_other_waqf", "المستند لا يخص هذا الوقف أو مؤرشف"],
];
const friendly = (m: string, fallback: string) => ERR.find(([k]) => m.includes(k))?.[1] || fallback;

const refresh = (message: string): FormState => {
  for (const p of ["/dashboard/governance", "/dashboard/governance/board", "/dashboard/meetings", "/dashboard/compliance/rules"]) revalidatePath(p);
  revalidatePath("/dashboard/meetings/[id]", "page");
  return { status: "ok", message };
};

export async function addMember(_: FormState, fd: FormData): Promise<FormState> {
  const ctx = await ctxFor(true);
  if ("error" in ctx) return { status: "error", message: ctx.error };
  const name = text(fd, "full_name", 160);
  const body = text(fd, "body", 120) || "مجلس النظارة";
  const role = text(fd, "role", 10);
  if (name.length < 2) return { status: "error", message: "اكتب اسم العضو" };
  if (!["chair", "member", "secretary"].includes(role)) return { status: "error", message: "اختر الصفة" };
  const { error } = await ctx.supabase.from("board_members").insert({
    waqf_id: ctx.waqfId, full_name: name, body, is_board: text(fd, "is_board", 5) !== "no", role,
    independent: text(fd, "independent", 5) === "yes", appointed_on: date(fd, "appointed_on"),
  });
  if (error) return { status: "error", message: "تعذّر إضافة العضو" };
  return refresh("أُضيف العضو");
}

export async function endMember(id: string) {
  const ctx = await ctxFor(true);
  if ("error" in ctx) return { error: ctx.error };
  const today = new Date(Date.now() + 3 * 3600_000).toISOString().slice(0, 10);
  const { data, error } = await ctx.supabase.from("board_members").update({ status: "ended", ended_on: today }).eq("id", id).eq("waqf_id", ctx.waqfId).eq("status", "active").select("id");
  if (error || !data?.length) return { error: "تعذّر إنهاء العضوية" };
  refresh("");
  return { success: true };
}

export async function saveMeetingsPerYear(_: FormState, fd: FormData): Promise<FormState> {
  const ctx = await ctxFor(true);
  if ("error" in ctx) return { status: "error", message: ctx.error };
  const n = Number(text(fd, "n", 3));
  if (!Number.isInteger(n) || n < 1 || n > 24) return { status: "error", message: "العدد من 1 إلى 24" };
  const { data, error } = await ctx.supabase.from("waqfs").update({ board_meetings_per_year: n }).eq("id", ctx.waqfId).select("id");
  if (error || !data?.length) return { status: "error", message: "تعذّر الحفظ" };
  return refresh("حُفظ العدد");
}

// fields m_<member id> = present | absent | excused
export async function saveAttendance(_: FormState, fd: FormData): Promise<FormState> {
  const ctx = await ctxFor(false);
  if ("error" in ctx) return { status: "error", message: ctx.error };
  const meetingId = text(fd, "meeting_id", 40);
  const rows = [...fd.entries()]
    .filter(([k, v]) => k.startsWith("m_") && UUID.test(k.slice(2)) && ["present", "absent", "excused"].includes(String(v)))
    .map(([k, v]) => ({ meeting_id: meetingId, member_id: k.slice(2), status: String(v), waqf_id: ctx.waqfId }));
  if (!rows.length) return { status: "error", message: "لا أعضاء لتسجيل حضورهم" };
  const { error } = await ctx.supabase.from("meeting_attendance").upsert(rows, { onConflict: "meeting_id,member_id" });
  if (error) return { status: "error", message: friendly(error.message, "تعذّر حفظ الحضور") };
  return refresh("حُفظ الحضور");
}

// fields v_<member id> = for | against | abstain | recused | "" (did not vote); conflict_note applies to recusals
export async function saveVotes(_: FormState, fd: FormData): Promise<FormState> {
  const ctx = await ctxFor(false);
  if ("error" in ctx) return { status: "error", message: ctx.error };
  const decisionId = text(fd, "decision_id", 40);
  const note = text(fd, "conflict_note", 1000) || null;
  const rows = [...fd.entries()]
    .filter(([k, v]) => k.startsWith("v_") && UUID.test(k.slice(2)) && ["for", "against", "abstain", "recused"].includes(String(v)))
    .map(([k, v]) => ({ decision_id: decisionId, member_id: k.slice(2), vote: String(v), conflict: v === "recused", conflict_note: v === "recused" ? note : null, waqf_id: ctx.waqfId }));
  if (!rows.length) return { status: "error", message: "لم يُسجَّل أي صوت" };
  const { error } = await ctx.supabase.from("decision_votes").upsert(rows, { onConflict: "decision_id,member_id" });
  if (error) return { status: "error", message: friendly(error.message, "تعذّر حفظ الأصوات") };
  return refresh("حُفظت الأصوات");
}

// Documenting needs the signed minutes from the archive; the database checks them and then locks the meeting
export async function documentMeeting(_: FormState, fd: FormData): Promise<FormState> {
  const ctx = await ctxFor(false);
  if ("error" in ctx) return { status: "error", message: ctx.error };
  const doc = text(fd, "minutes_document_id", 40);
  const signedOn = date(fd, "minutes_signed_on");
  const signatories = text(fd, "minutes_signatories", 300);
  if (!UUID.test(doc)) return { status: "error", message: "اختر المحضر الموقّع من الأرشيف" };
  if (!signedOn) return { status: "error", message: "اكتب تاريخ التوقيع" };
  if (signatories.length < 2) return { status: "error", message: "اكتب أسماء الموقّعين" };
  const { data, error } = await ctx.supabase.from("meetings")
    .update({ status: "documented", minutes_document_id: doc, minutes_signed_on: signedOn, minutes_signatories: signatories })
    .eq("id", text(fd, "id", 40)).eq("waqf_id", ctx.waqfId).select("id");
  if (error || !data?.length) return { status: "error", message: friendly(error?.message || "", "تعذّر التوثيق") };
  return refresh("وُثّق الاجتماع بمحضره الموقّع");
}

export async function addDeclaration(_: FormState, fd: FormData): Promise<FormState> {
  const ctx = await ctxFor(false);
  if ("error" in ctx) return { status: "error", message: ctx.error };
  const has = text(fd, "has_conflict", 5) === "yes";
  const details = text(fd, "details", 2000);
  const year = Number(text(fd, "year", 4));
  if (!Number.isInteger(year) || year < 2000) return { status: "error", message: "اختر السنة" };
  if (has && details.length < 3) return { status: "error", message: "اذكر تفاصيل التعارض" };
  const { error } = await ctx.supabase.from("conflict_declarations").insert({
    member_id: text(fd, "member_id", 40), year, has_conflict: has, details: details || null, waqf_id: ctx.waqfId,
  });
  if (error) return { status: "error", message: friendly(error.message, "تعذّر تسجيل الإقرار") };
  return refresh("سُجّل الإقرار");
}

// Decision follow-up: owner and due date, then implementation, then the review after it
export async function saveFollowUp(_: FormState, fd: FormData): Promise<FormState> {
  const ctx = await ctxFor(false);
  if ("error" in ctx) return { status: "error", message: ctx.error };
  const id = text(fd, "id", 40);
  const step = text(fd, "step", 12);
  let patch: Record<string, string | null>;
  if (step === "plan") {
    const due = date(fd, "due_date");
    if (!due) return { status: "error", message: "حدد موعد التنفيذ" };
    patch = { owner: text(fd, "owner", 160) || null, due_date: due };
  } else if (step === "implement") {
    const on = date(fd, "implemented_on");
    if (!on) return { status: "error", message: "حدد تاريخ التنفيذ" };
    patch = { implemented_on: on, implementation_note: text(fd, "note") || null };
  } else if (step === "review") {
    const on = date(fd, "reviewed_on");
    if (!on) return { status: "error", message: "حدد تاريخ المراجعة" };
    if (text(fd, "note").length < 3) return { status: "error", message: "اكتب نتيجة المراجعة" };
    patch = { reviewed_on: on, review_note: text(fd, "note") };
  } else return { status: "error", message: "إجراء غير معروف" };
  const { data, error } = await ctx.supabase.from("decisions").update(patch).eq("id", id).eq("waqf_id", ctx.waqfId).select("id");
  if (error || !data?.length) return { status: "error", message: friendly(error?.message || "", "تعذّر الحفظ") };
  return refresh("حُفظت المتابعة");
}
