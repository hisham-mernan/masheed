import Link from "next/link";
import { createClient, getUser } from "@/lib/supabase/server";
import { getWaqfScope } from "@/lib/waqf-scope";
import { addReportFiling, updateReportFiling, withdrawReportFiling } from "@/lib/compliance/actions";
import AdminForm from "@/components/platform/AdminForm";
import StatusButtons from "@/components/dashboard/StatusButtons";
import { PageHead, s } from "@/components/platform/ui";

const KIND_AR: Record<string, string> = { financial_statements: "القوائم المالية", budget: "الميزانية السنوية" };

type Filing = {
  id: string; kind: string; fiscal_year: number; document_id: string; approved_on: string; approved_by: string; meeting_id: string | null;
  auditor_name: string | null; auditor_license: string | null; filed_on: string | null; gaw_reference: string | null;
};

// Report filing register: each year's approved statements and budget, the auditor, and the filing with GAW.
// Rules R18–R21 read it before falling back to evidence (migration 40).
export default async function ReportFilingsPage() {
  const supabase = await createClient();
  const { data: { user } } = await getUser(supabase);
  const { data: profile } = await supabase.from("profiles").select("role, waqf_id, is_platform_admin").eq("id", user?.id).single();
  const scope = profile?.is_platform_admin ? await getWaqfScope() : null;
  const waqfId = scope && scope !== "all" ? scope : profile?.waqf_id;
  const canWrite = !!profile?.is_platform_admin || ["admin", "supervisor"].includes(profile?.role || "");
  const canWithdraw = !!profile?.is_platform_admin || profile?.role === "admin";

  if (!waqfId) {
    return (
      <div className="fade-in">
        <PageHead title="سجل اعتماد التقارير وإيداعها" />
        <div className={`${s.alert} ${s.alertInfo}`}>{scope === "all" ? "اختر وقفاً محدداً من المبدّل لعرض سجله." : "لا يوجد وقف مرتبط بحسابك."}</div>
      </div>
    );
  }

  const [{ data: rows, error }, { data: docs }, { data: meetings }] = await Promise.all([
    supabase.from("report_filings").select("id, kind, fiscal_year, document_id, approved_on, approved_by, meeting_id, auditor_name, auditor_license, filed_on, gaw_reference")
      .eq("waqf_id", waqfId).eq("status", "active").order("fiscal_year", { ascending: false }).order("kind"),
    supabase.from("documents").select("id, title").eq("waqf_id", waqfId).eq("status", "active").order("created_at", { ascending: false }).limit(200),
    supabase.from("meetings").select("id, title, meeting_date").eq("waqf_id", waqfId).order("meeting_date", { ascending: false }).limit(60),
  ]);
  const filings = (rows || []) as Filing[];
  const docTitle = new Map((docs || []).map((d) => [d.id, d.title]));
  const meetingTitle = new Map((meetings || []).map((m) => [m.id, `${m.title} (${m.meeting_date})`]));
  const lastYear = new Date().getUTCFullYear() - 1;

  return (
    <div className="fade-in">
      <PageHead
        title="سجل اعتماد التقارير وإيداعها"
        lead="القوائم المالية والميزانية بعد اعتمادها: التقرير المعتمد من الأرشيف، وجهة الاعتماد وتاريخه، ثم المراجع الخارجي والإيداع لدى الهيئة. تُقرأ منه القواعد R18 إلى R21 في مؤشر الامتثال دون رفع دليل منفصل."
        action={<Link href="/dashboard/reports" className={`${s.btn} ${s.btnGhost}`}>مركز التقارير</Link>}
      />

      {error && <div className={`${s.alert} ${s.alertWarn}`}>السجل غير متاح بعد في قاعدة البيانات (يحتاج الترحيل 40).</div>}

      <section className={s.panel}>
        <h2>التقارير المسجلة</h2>
        {!filings.length ? <p>لا تقارير مسجلة بعد.</p> : (
          <div className={s.tableWrap}>
            <table className={s.table}>
              <thead><tr><th>التقرير</th><th>السنة</th><th>الاعتماد</th><th>المراجع الخارجي</th><th>الإيداع لدى الهيئة</th><th></th></tr></thead>
              <tbody>
                {filings.map((f) => (
                  <tr key={f.id}>
                    <td>{KIND_AR[f.kind] || f.kind}<br /><small>{docTitle.get(f.document_id) || "مستند الأرشيف"}</small></td>
                    <td>{f.fiscal_year}</td>
                    <td>{f.approved_on}<br /><small>{f.approved_by}{f.meeting_id && meetingTitle.get(f.meeting_id) ? ` · ${meetingTitle.get(f.meeting_id)}` : ""}</small></td>
                    <td>{f.kind === "budget" ? "—" : f.auditor_name ? <>{f.auditor_name}<br /><small>ترخيص {f.auditor_license}</small></> : <small>لم يُسجَّل</small>}</td>
                    <td>{f.kind === "budget" ? "—" : f.filed_on ? <>{f.filed_on}<br /><small>المرجع {f.gaw_reference}</small></> : <small>لم يُودَع</small>}</td>
                    <td>
                      {canWrite && f.kind === "financial_statements" && !f.filed_on && (
                        <details>
                          <summary style={{ cursor: "pointer" }}>{f.auditor_name ? "تسجيل الإيداع" : "المراجع والإيداع"}</summary>
                          <div style={{ minWidth: 260, marginTop: "0.5rem" }}>
                            <AdminForm compact action={updateReportFiling} hidden={{ id: f.id }} submit="حفظ" fields={[
                              ...(f.auditor_name ? [] : [
                                { name: "auditor_name", label: "المراجع الخارجي", optional: true },
                                { name: "auditor_license", label: "رقم ترخيصه من الهيئة السعودية للمراجعين والمحاسبين", optional: true },
                              ]),
                              { name: "filed_on", label: "تاريخ الإيداع لدى الهيئة", type: "date" as const, optional: true },
                              { name: "gaw_reference", label: "مرجع الإيداع في بوابة الهيئة", optional: true },
                            ]} />
                          </div>
                        </details>
                      )}
                      {canWithdraw && <StatusButtons id={f.id} action={withdrawReportFiling} options={[{ value: "withdrawn", label: "سحب", danger: true }]} />}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        <p><small>بيانات الاعتماد لا تُعدّل بعد تسجيلها، والتقرير المودع لدى الهيئة يبقى كما هو. السجل الخاطئ يسحبه مدير الوقف ثم يُسجَّل من جديد.</small></p>
      </section>

      {canWrite && (
        <section className={s.panel}>
          <h2>تسجيل اعتماد تقرير</h2>
          <p>اطبع التقرير من مركز التقارير، ثم ارفع نسخته المعتمدة الموقعة إلى أرشيف المستندات واخترها هنا.</p>
          <div style={{ maxWidth: 680 }}>
            <AdminForm action={addReportFiling} submit="تسجيل الاعتماد" fields={[
              { name: "kind", label: "التقرير", type: "select", options: [["financial_statements", "القوائم المالية"], ["budget", "الميزانية السنوية"]] },
              { name: "fiscal_year", label: "السنة المالية", type: "number", defaultValue: String(lastYear) },
              { name: "document_id", label: "التقرير المعتمد من الأرشيف", type: "select", options: [["", "— اختر المستند —"], ...(docs || []).map((d) => [d.id, d.title] as [string, string])] },
              { name: "approved_on", label: "تاريخ الاعتماد", type: "date" },
              { name: "approved_by", label: "جهة الاعتماد", placeholder: "مثال: مجلس النظارة", defaultValue: "مجلس النظارة" },
              { name: "meeting_id", label: "اجتماع الاعتماد", type: "select", optional: true, options: [["", "— بدون —"], ...(meetings || []).map((m) => [m.id, `${m.title} (${m.meeting_date})`] as [string, string])] },
            ]} />
          </div>
        </section>
      )}
    </div>
  );
}
