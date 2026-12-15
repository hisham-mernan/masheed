import Link from "next/link";
import { notFound } from "next/navigation";
import { createClient, getUser } from "@/lib/supabase/server";
import { documentMeeting, saveAttendance, saveVotes } from "@/lib/governance-actions";
import AdminForm from "@/components/platform/AdminForm";
import { PageHead, Pill, s } from "@/components/platform/ui";

export const metadata = { title: "محضر الاجتماع | مَشيد" };

const ATT_AR: Record<string, [string, string]> = { present: ["حاضر", "pOk"], absent: ["غائب", "pBad"], excused: ["معتذر", "pWait"] };
const VOTE_AR: Record<string, string> = { for: "مع", against: "ضد", abstain: "ممتنع", recused: "متنحٍّ لتعارض مصالح" };
const DEC_AR: Record<string, [string, string]> = { pending: ["بانتظار البت", "pWait"], approved: ["معتمد", "pOk"], rejected: ["مرفوض", "pBad"] };
const MEET_AR: Record<string, [string, string]> = { scheduled: ["مجدول", "pNew"], in_voting: ["قيد التصويت", "pWait"], documented: ["موثق", "pOk"] };

// Put the current value first so the select starts on it
const withCurrent = (opts: [string, string][], current?: string) => (current ? [...opts.filter(([v]) => v === current), ...opts.filter(([v]) => v !== current)] : opts);

export default async function MeetingPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const supabase = await createClient();
  const { data: { user } } = await getUser(supabase);
  const { data: profile } = await supabase.from("profiles").select("role, is_platform_admin").eq("id", user?.id).single();
  const isStaff = !!profile?.is_platform_admin || ["admin", "supervisor"].includes(profile?.role || "");

  const { data: meeting } = await supabase.from("meetings").select("id, waqf_id, title, committee, meeting_date, status, notes, minutes_signed_on, minutes_signatories, documents:minutes_document_id(id, title)").eq("id", id).single();
  if (!meeting) notFound();

  const [{ data: members }, { data: attendance }, { data: decisions }, { data: docs }] = await Promise.all([
    supabase.from("board_members").select("id, full_name, role, is_board, body").eq("waqf_id", meeting.waqf_id).eq("status", "active").order("is_board", { ascending: false }).order("created_at"),
    supabase.from("meeting_attendance").select("member_id, status").eq("meeting_id", id),
    supabase.from("decisions").select("id, title, status, decision_votes(member_id, vote, conflict, conflict_note)").eq("meeting_id", id).order("created_at"),
    // Signed minutes come from the archive: minutes first, then the newest documents
    supabase.from("documents").select("id, title, doc_type, doc_date").eq("waqf_id", meeting.waqf_id).eq("status", "active").order("created_at", { ascending: false }).limit(100),
  ]);
  const minutesDoc = meeting.documents as unknown as { id: string; title: string } | null;
  const docOptions = [...(docs || [])].sort((a, b) => Number(b.doc_type === "minutes") - Number(a.doc_type === "minutes"))
    .map((x) => [x.id, `${x.doc_type === "minutes" ? "محضر · " : ""}${x.title}${x.doc_date ? ` (${x.doc_date})` : ""}`] as [string, string]);
  const attOf = new Map((attendance || []).map((a) => [a.member_id, a.status]));
  const nameOf = new Map((members || []).map((m) => [m.id, m.full_name]));
  const present = (members || []).filter((m) => attOf.get(m.id) === "present");
  const documented = meeting.status === "documented";
  const canEdit = isStaff && !documented;

  return (
    <div className="fade-in" style={{ display: "flex", flexDirection: "column", gap: "1.5rem" }}>
      <PageHead
        title={meeting.title}
        lead={`${meeting.committee || "مجلس النظارة"} · ${meeting.meeting_date}${meeting.notes ? ` · ${meeting.notes}` : ""}`}
        action={<Link href="/dashboard/meetings" className={`${s.btn} ${s.btnGhost}`}>كل الاجتماعات</Link>}
      />
      <div style={{ display: "flex", gap: "0.75rem", alignItems: "center", flexWrap: "wrap" }}>
        <Pill map={MEET_AR} value={meeting.status} />
        <span className={s.muted}>{present.length} حاضر من {(members || []).length} عضو</span>
      </div>

      <section className={s.panel}>
        <h2>المحضر الموقّع</h2>
        {documented ? (
          minutesDoc ? (
            <div className={s.summary}>
              <div><span>المحضر</span><b><Link href="/dashboard/ocr">{minutesDoc.title}</Link></b></div>
              <div><span>تاريخ التوقيع</span><b>{meeting.minutes_signed_on}</b></div>
              <div><span>الموقّعون</span><b>{meeting.minutes_signatories}</b></div>
            </div>
          ) : <p className={s.muted}>وُثّق هذا الاجتماع قبل اشتراط المحضر الموقّع.</p>
        ) : !isStaff ? (
          <p className={s.muted}>يوثّق المدير أو المشرف الاجتماع بإرفاق محضره الموقّع.</p>
        ) : !attendance?.length && (members || []).length ? (
          <p className={s.muted}>سجّل الحضور أولاً، ثم أرفق المحضر الموقّع لتوثيق الاجتماع.</p>
        ) : docOptions.length ? (
          <>
            <p className={s.muted}>ارفع المحضر الموقّع في <Link href="/dashboard/ocr">أرشيف المستندات</Link> (النوع: محضر اجتماع)، ثم اختره هنا. التوثيق يُقفل الاجتماع وحضوره وتصويته.</p>
            <AdminForm action={documentMeeting} hidden={{ id: meeting.id }} submit="توثيق الاجتماع بالمحضر" fields={[
              { name: "minutes_document_id", label: "المحضر الموقّع", type: "select", options: docOptions },
              { name: "minutes_signed_on", label: "تاريخ التوقيع", type: "date" },
              { name: "minutes_signatories", label: "الموقّعون", placeholder: "مثال: رئيس المجلس، أمين السر" },
            ]} />
          </>
        ) : (
          <p className={s.muted}>لا مستندات في الأرشيف. ارفع المحضر الموقّع في <Link href="/dashboard/ocr">أرشيف المستندات</Link> أولاً.</p>
        )}
      </section>

      <section className={s.panel}>
        <h2>الحضور</h2>
        {!(members || []).length ? (
          <p className={s.empty}>لا أعضاء مسجلون. <Link href="/dashboard/governance/board">أضف أعضاء المجلس واللجان</Link>.</p>
        ) : canEdit ? (
          <div style={{ maxWidth: 560 }}>
            <AdminForm action={saveAttendance} hidden={{ meeting_id: meeting.id }} submit="حفظ الحضور" fields={(members || []).map((m) => ({
              name: `m_${m.id}`, label: `${m.full_name}${m.is_board ? "" : ` (${m.body})`}`, type: "select" as const,
              options: withCurrent([["present", "حاضر"], ["absent", "غائب"], ["excused", "معتذر"]], attOf.get(m.id)),
            }))} />
          </div>
        ) : (
          <div className={s.tableWrap}>
            <table className={s.table}>
              <tbody>
                {(members || []).map((m) => (
                  <tr key={m.id}><td>{m.full_name}</td><td>{attOf.has(m.id) ? <Pill map={ATT_AR} value={attOf.get(m.id)!} /> : <span className={s.muted}>لم يُسجَّل</span>}</td></tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>

      <section className={s.panel}>
        <h2>قرارات الاجتماع والتصويت</h2>
        <p className={s.muted}>يصوّت الحاضرون فقط. من له تعارض مصالح يُسجَّل متنحياً ولا يُحتسب صوته. يُعتمد القرار أو يُرفض من سجل القرارات وفق أغلبية الأصوات، ومن شخص غير من سجّله.</p>
        {decisions?.length ? decisions.map((d) => {
          const votes = (d.decision_votes || []) as { member_id: string; vote: string; conflict: boolean; conflict_note: string | null }[];
          const count = (v: string) => votes.filter((x) => x.vote === v).length;
          return (
            <article key={d.id} style={{ borderTop: "1px solid var(--border-color)", paddingTop: "1rem", marginTop: "1rem" }}>
              <div style={{ display: "flex", gap: "0.75rem", alignItems: "center", flexWrap: "wrap" }}>
                <b>{d.title}</b><Pill map={DEC_AR} value={d.status} />
                <span className={s.muted}>مع {count("for")} · ضد {count("against")} · ممتنع {count("abstain")} · متنحٍّ {count("recused")}</span>
              </div>
              {votes.length > 0 && (
                <ul className={s.muted} style={{ margin: "0.5rem 0 0", paddingInlineStart: "1.1rem" }}>
                  {votes.map((v) => <li key={v.member_id}>{nameOf.get(v.member_id) || "عضو سابق"}: {VOTE_AR[v.vote]}{v.conflict_note ? ` (${v.conflict_note})` : ""}</li>)}
                </ul>
              )}
              {canEdit && d.status === "pending" && present.length > 0 && (
                <details style={{ marginTop: "0.5rem" }}>
                  <summary style={{ cursor: "pointer", fontWeight: 700, color: "var(--color-primary, #8561AD)" }}>تسجيل الأصوات</summary>
                  <div style={{ maxWidth: 560 }}>
                    <AdminForm action={saveVotes} hidden={{ decision_id: d.id }} submit="حفظ الأصوات" fields={[
                      ...present.map((m) => ({
                        name: `v_${m.id}`, label: m.full_name, type: "select" as const,
                        options: withCurrent([["", "— لم يصوّت —"], ["for", "مع"], ["against", "ضد"], ["abstain", "ممتنع"], ["recused", "متنحٍّ لتعارض مصالح"]], votes.find((x) => x.member_id === m.id)?.vote),
                      })),
                      { name: "conflict_note", label: "سبب التنحي", type: "textarea" as const, optional: true },
                    ]} />
                  </div>
                </details>
              )}
              {canEdit && d.status === "pending" && !present.length && <p className={s.muted}>سجّل الحضور أولاً ليصوّت الحاضرون.</p>}
            </article>
          );
        }) : <p className={s.empty}>لا قرارات مرتبطة بهذا الاجتماع. اربط القرار بالاجتماع عند تسجيله في <Link href="/dashboard/governance">سجل القرارات</Link>.</p>}
      </section>
    </div>
  );
}
