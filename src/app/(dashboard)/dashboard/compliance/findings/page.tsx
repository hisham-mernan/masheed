import Link from "next/link";
import { createClient, getUser } from "@/lib/supabase/server";
import { getWaqfScope } from "@/lib/waqf-scope";
import { moveFinding, raiseFinding } from "@/lib/user-actions";
import AdminForm from "@/components/platform/AdminForm";
import { PageHead, Pill, s } from "@/components/platform/ui";

export const metadata = { title: "ملاحظات المراجعة | مَشيد" };

const AREA_AR: Record<string, string> = { finance: "المالية", distributions: "التوزيع والصرف", assets: "الأصول", beneficiaries: "المستفيدون", contracts: "العقود", governance: "الحوكمة", compliance: "الامتثال", other: "أخرى" };
const SEV: Record<string, [string, string]> = { high: ["عالية", "pBad"], medium: ["متوسطة", "pWait"], low: ["منخفضة", "pNew"] };
const STATUS: Record<string, [string, string]> = { open: ["مفتوحة", "pWait"], responded: ["رُد عليها", "pNew"], closed: ["مقفلة", "pOk"] };
const fmt = (iso: string) => new Date(iso).toLocaleDateString("ar-SA-u-nu-latn");

type Finding = {
  id: string; area: string; severity: string; title: string; detail: string; due_date: string | null; status: string;
  response: string | null; responded_at: string | null; closing_note: string | null; closed_at: string | null; created_at: string; created_by: string | null; responded_by: string | null;
};

export default async function FindingsPage() {
  const supabase = await createClient();
  const { data: { user } } = await getUser(supabase);
  const { data: me } = await supabase.from("profiles").select("role, waqf_id, is_platform_admin").eq("id", user?.id).single();
  const scope = me?.is_platform_admin ? await getWaqfScope() : null;
  const waqfId = scope && scope !== "all" ? scope : me?.waqf_id;
  const role = me?.is_platform_admin ? "platform" : me?.role || "";
  const canRead = ["platform", "admin", "supervisor", "auditor"].includes(role);
  const canRaise = ["platform", "admin", "auditor"].includes(role);
  const canRespond = ["platform", "admin", "supervisor"].includes(role);
  const canClose = ["platform", "auditor", "admin"].includes(role);

  if (!waqfId || !canRead) {
    return (
      <div className="fade-in">
        <PageHead title="ملاحظات المراجعة" />
        <div className={`${s.alert} ${s.alertInfo}`}>{!waqfId ? "اختر وقفاً محدداً من المبدّل." : "ملاحظات المراجعة للمدير والمشرف والمراجع."}</div>
      </div>
    );
  }

  const { data, error } = await supabase.from("audit_findings")
    .select("id, area, severity, title, detail, due_date, status, response, responded_at, closing_note, closed_at, created_at, created_by, responded_by")
    .eq("waqf_id", waqfId).order("created_at", { ascending: false }).limit(200);
  const findings = (data || []) as Finding[];
  const open = findings.filter((f) => f.status !== "closed");
  const closed = findings.filter((f) => f.status === "closed");
  const today = new Date(Date.now() + 3 * 3600_000).toISOString().slice(0, 10);

  return (
    <div className="fade-in" style={{ display: "flex", flexDirection: "column", gap: "1.5rem" }}>
      <PageHead
        title="ملاحظات المراجعة"
        lead="يسجّل المراجع ملاحظاته على سجلات الوقف، ويرد عليها المدير أو المشرف، ثم يقفلها المراجع أو يعيدها إن لم يكفِ الرد. لا يرد على الملاحظة من أثارها، ولا يقفلها من رد عليها."
        action={<Link href="/dashboard/compliance" className={`${s.btn} ${s.btnGhost}`}>المستخدمون والصلاحيات</Link>}
      />
      {error && <div className={`${s.alert} ${s.alertWarn}`}>جدول الملاحظات غير موجود بعد في قاعدة البيانات (الترحيل 27).</div>}

      <section className={s.panel}>
        <h2>ملاحظات قائمة ({open.length})</h2>
        {open.length ? open.map((f) => {
          const late = f.status === "open" && f.due_date && f.due_date < today;
          const mine = f.created_by === user?.id;
          return (
            <article key={f.id} style={{ borderTop: "1px solid var(--border-color)", paddingTop: "1rem", marginTop: "1rem" }}>
              <div style={{ display: "flex", gap: "0.6rem", alignItems: "center", flexWrap: "wrap" }}>
                <b>{f.title}</b><Pill map={SEV} value={f.severity} /><Pill map={STATUS} value={f.status} />
                <span className={s.muted}>{AREA_AR[f.area]} · {fmt(f.created_at)}{f.due_date ? ` · الرد قبل ${f.due_date}` : ""}</span>
                {late && <span className={`${s.pill} ${s.pBad}`}>متأخر</span>}
              </div>
              <p style={{ whiteSpace: "pre-wrap", margin: "0.5rem 0" }}>{f.detail}</p>
              {f.response && <p style={{ whiteSpace: "pre-wrap", margin: "0.25rem 0" }}><b>الرد{f.responded_at ? ` (${fmt(f.responded_at)})` : ""}:</b> {f.response}</p>}
              <div className={s.grid2} style={{ marginTop: "0.5rem" }}>
                {canRespond && !mine && (
                  <details>
                    <summary style={{ cursor: "pointer", color: "#8561AD", fontWeight: 700 }}>{f.status === "responded" ? "تعديل الرد" : "الرد على الملاحظة"}</summary>
                    <AdminForm compact action={moveFinding} hidden={{ id: f.id, step: "respond" }} submit="إرسال الرد" fields={[{ name: "note", label: "الرد والإجراء المتخذ", type: "textarea" }]} />
                  </details>
                )}
                {canClose && (role !== "admin" || mine) && f.status === "responded" && f.responded_by !== user?.id && (
                  <details>
                    <summary style={{ cursor: "pointer", color: "#15803D", fontWeight: 700 }}>إقفال الملاحظة</summary>
                    <AdminForm compact action={moveFinding} hidden={{ id: f.id, step: "close" }} submit="إقفال" fields={[{ name: "note", label: "ما تحقق منه المراجع", type: "textarea" }]} />
                  </details>
                )}
                {role === "auditor" && f.status === "responded" && (
                  <details>
                    <summary style={{ cursor: "pointer", color: "#B45309", fontWeight: 700 }}>إعادة (الرد غير كافٍ)</summary>
                    <AdminForm compact action={moveFinding} hidden={{ id: f.id, step: "reopen" }} submit="إعادة" fields={[]} />
                  </details>
                )}
              </div>
            </article>
          );
        }) : <p className={s.empty}>لا ملاحظات قائمة.</p>}
      </section>

      {canRaise && (
        <section className={s.panel}>
          <h2>تسجيل ملاحظة</h2>
          <div style={{ maxWidth: 560 }}>
            <AdminForm action={raiseFinding} submit="تسجيل" fields={[
              { name: "title", label: "العنوان" },
              { name: "area", label: "المجال", type: "select", options: Object.entries(AREA_AR) },
              { name: "severity", label: "الأهمية", type: "select", options: [["medium", "متوسطة"], ["high", "عالية"], ["low", "منخفضة"]] },
              { name: "detail", label: "التفاصيل والسجل المعني", type: "textarea" },
              { name: "due_date", label: "موعد الرد", type: "date", optional: true },
            ]} />
          </div>
        </section>
      )}

      {closed.length > 0 && (
        <section className={s.panel}>
          <h2>ملاحظات مقفلة ({closed.length})</h2>
          <div className={s.tableWrap}>
            <table className={s.table}>
              <thead><tr><th>الملاحظة</th><th>الرد</th><th>الإقفال</th></tr></thead>
              <tbody>
                {closed.map((f) => (
                  <tr key={f.id}>
                    <td><b>{f.title}</b><div className={s.muted}>{AREA_AR[f.area]} · {fmt(f.created_at)}</div></td>
                    <td style={{ whiteSpace: "pre-wrap" }}>{f.response}</td>
                    <td style={{ whiteSpace: "pre-wrap" }}>{f.closing_note}<div className={s.muted}>{f.closed_at ? fmt(f.closed_at) : ""}</div></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      )}
    </div>
  );
}
