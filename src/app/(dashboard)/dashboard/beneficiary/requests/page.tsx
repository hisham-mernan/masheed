import Link from "next/link";
import { createClient, getUser } from "@/lib/supabase/server";
import { getWaqfScope } from "@/lib/waqf-scope";
import { nowMs } from "@/lib/account";
import { loadCompliance } from "@/lib/compliance/load";
import { loadHolidays, riyadhToday, workingDaysLeft } from "@/lib/deadlines";
import { answerRequest, applyDataUpdate, inviteBeneficiary, publishStatement, saveResponseDays, unlinkBeneficiary, withdrawStatement } from "@/lib/beneficiary-portal-actions";
import AdminForm from "@/components/platform/AdminForm";
import StatusButtons from "@/components/dashboard/StatusButtons";
import { PageHead, Pill, s } from "@/components/platform/ui";

export const metadata = { title: "طلبات المستفيدين والبوابة | مَشيد" };

const KIND_AR: Record<string, string> = { inquiry: "استفسار", complaint: "شكوى", data_update: "تحديث بيانات" };
const REQ_STATUS: Record<string, [string, string]> = { open: ["مفتوح", "pWait"], answered: ["تم الرد", "pOk"], rejected: ["مرفوض", "pBad"] };
const RULE_STATUS: Record<string, [string, string]> = { met: ["مستوفاة", "pOk"], partial: ["جزئياً", "pWait"], missing: ["ناقصة", "pOff"], failed: ["غير مستوفاة", "pBad"], expired: ["منتهية", "pBad"], na: ["لا تنطبق", "pOff"] };
const SAR = (n: number | string | null) => Number(n || 0).toLocaleString("en-US", { maximumFractionDigits: 2 });
const fmtDate = (iso: string) => new Date(iso.slice(0, 10) + "T00:00:00Z").toLocaleDateString("ar-SA-u-nu-latn", { dateStyle: "medium", timeZone: "UTC" });

export default async function BeneficiaryRequestsPage() {
  const supabase = await createClient();
  const { data: { user } } = await getUser(supabase);
  const { data: profile } = await supabase.from("profiles").select("role, waqf_id, is_platform_admin").eq("id", user?.id).single();
  const scope = profile?.is_platform_admin ? await getWaqfScope() : null;
  const waqfId = scope && scope !== "all" ? scope : profile?.waqf_id;
  const isAdmin = !!profile?.is_platform_admin || profile?.role === "admin";
  const isStaff = isAdmin || profile?.role === "supervisor";

  if (!waqfId) {
    return (
      <div className="fade-in">
        <PageHead title="طلبات المستفيدين والبوابة" />
        <div className={`${s.alert} ${s.alertInfo}`}>{scope === "all" ? "اختر وقفاً محدداً من المبدّل." : "لا يوجد وقف مرتبط بحسابك."}</div>
      </div>
    );
  }

  const now = nowMs();
  const today = riyadhToday(now);
  const hol = await loadHolidays(supabase);
  const [{ data: requests, error: reqError }, { data: bens }, { data: links }, { data: statements }, { data: waqf }, compliance] = await Promise.all([
    supabase.from("beneficiary_requests").select("id, kind, subject, body, proposed, status, response, due_date, responded_at, created_at, beneficiaries(name)").eq("waqf_id", waqfId).order("created_at", { ascending: false }).limit(200),
    supabase.from("beneficiaries").select("id, name, status").eq("waqf_id", waqfId).eq("status", "active").order("name"),
    supabase.rpc("beneficiary_portal_links", { p_waqf: waqfId }),
    supabase.from("beneficiary_statements").select("id, period_start, period_end, income, expenses, distributed, note, published_at").eq("waqf_id", waqfId).eq("status", "published").order("period_end", { ascending: false }),
    supabase.from("waqfs").select("beneficiary_response_days").eq("id", waqfId).single(),
    loadCompliance(supabase, waqfId, now),
  ]);
  const open = (requests || []).filter((r) => r.status === "open").sort((a, b) => a.due_date.localeCompare(b.due_date));
  const closed = (requests || []).filter((r) => r.status !== "open").slice(0, 40);
  type Link = { beneficiary_id: string; linked: boolean; invited_email: string | null; invite_expires: string | null };
  const linkRows = (links || []) as Link[];
  const linkOf = new Map<string, Link>(linkRows.map((l) => [l.beneficiary_id, l]));
  const linkedCount = linkRows.filter((l) => l.linked).length;
  const rules = ["R12", "R13", "R07"].map((code) => compliance?.results.find((r) => r.rule.code === code)).filter(Boolean);
  const days = waqf?.beneficiary_response_days ?? 10;

  return (
    <div className="fade-in" style={{ display: "flex", flexDirection: "column", gap: "1.5rem" }}>
      <PageHead
        title="طلبات المستفيدين والبوابة"
        lead="يدخل المستفيد بوابته بدعوة، فيرى حصته وتوزيعاته والقوائم المنشورة، ويرسل استفساراته وشكاواه وطلبات تحديث بياناته. هنا تُرد الطلبات وتُدار الدعوات وتُنشر القوائم."
        action={<Link href="/dashboard/beneficiary" className={`${s.btn} ${s.btnGhost}`}>سجل المستفيدين</Link>}
      />
      {reqError && <div className={`${s.alert} ${s.alertWarn}`}>جداول البوابة غير موجودة بعد في قاعدة البيانات (الترحيل 24).</div>}

      <section className={s.panel}>
        <h2>القواعد المرتبطة</h2>
        <div className={s.tableWrap}>
          <table className={s.table}>
            <tbody>
              {rules.map((r) => r && (
                <tr key={r.rule.code}>
                  <td className={s.num}>{r.rule.code}</td>
                  <td><b>{r.rule.title}</b><div className={s.muted}>{r.note}</div></td>
                  <td><Pill map={RULE_STATUS} value={r.status} /></td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>

      <section className={s.panel}>
        <h2>طلبات مفتوحة ({open.length})</h2>
        <p className={s.muted}>مدة الرد المعتمدة {days} أيام عمل من وصول الطلب. تحديث الآيبان أو العنوان يطبّقه المدير بعد التأكد من صاحب الطلب.</p>
        {open.length ? (
          <div className={s.tableWrap}>
            <table className={s.table}>
              <thead><tr><th>الطلب</th><th>المستفيد</th><th>الرد قبل</th>{isStaff && <th style={{ minWidth: 260 }}>الرد</th>}</tr></thead>
              <tbody>
                {open.map((r) => {
                  const left = workingDaysLeft(today, r.due_date, hol);
                  const proposed = (r.proposed || {}) as { address?: string; iban?: string };
                  return (
                    <tr key={r.id}>
                      <td>
                        <b>{r.subject}</b> <span className={s.muted}>· {KIND_AR[r.kind]}</span>
                        <div className={s.muted} style={{ whiteSpace: "pre-wrap" }}>{r.body}</div>
                        {r.kind === "data_update" && (
                          <div style={{ marginTop: "0.35rem" }}>
                            {proposed.address && <div>العنوان الجديد: {proposed.address}</div>}
                            {proposed.iban && <div>الآيبان الجديد: <span dir="ltr">{proposed.iban}</span></div>}
                          </div>
                        )}
                      </td>
                      <td>{(r.beneficiaries as unknown as { name: string } | null)?.name}</td>
                      <td>
                        <span className={s.num}>{fmtDate(r.due_date)}</span>
                        <div><span className={`${s.pill} ${r.due_date < today ? s.pBad : left <= 2 ? s.pWait : s.pNew}`}>{r.due_date < today ? "متأخر" : `باقٍ ${left} يوم عمل`}</span></div>
                      </td>
                      {isStaff && (
                        <td>
                          {r.kind === "data_update" && isAdmin && (
                            <div style={{ marginBottom: "0.5rem" }}><StatusButtons id={r.id} action={applyDataUpdate} options={[{ value: "apply", label: "تطبيق على السجل" }]} /></div>
                          )}
                          <AdminForm compact action={answerRequest} hidden={{ id: r.id }} submit="إرسال الرد" fields={[
                            { name: "status", label: "الإجراء", type: "select", options: [["answered", "رد"], ["rejected", "رفض مع السبب"]] },
                            { name: "response", label: "الرد للمستفيد", type: "textarea" },
                          ]} />
                        </td>
                      )}
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        ) : <p className={s.empty}>لا طلبات مفتوحة.</p>}
      </section>

      <div className={s.grid2}>
        <section className={s.panel}>
          <h2>دعوة مستفيد للبوابة</h2>
          <p className={s.muted}>{linkedCount} من {(bens || []).length} مستفيد نشط لهم دخول. الدعوة لبريد واحد وتنتهي بعد 7 أيام، ولا تفتح للمستفيد أي بيانات غير بياناته.</p>
          {isStaff && (bens || []).length > 0 && (
            <AdminForm action={inviteBeneficiary} submit="إنشاء رابط الدعوة" fields={[
              { name: "beneficiary_id", label: "المستفيد", type: "select", options: (bens || []).filter((b) => !linkOf.get(b.id)?.linked).map((b) => [b.id, b.name] as [string, string]) },
              { name: "email", label: "بريد المستفيد" },
            ]} />
          )}
        </section>
        <section className={s.panel}>
          <h2>مدة الرد المعتمدة</h2>
          <p className={s.muted}>المدة التي يلتزم بها الوقف للرد على استفسارات المستفيدين وشكاواهم، بأيام العمل. تظهر للمستفيد في بوابته، وبها تُقاس القاعدة R12.</p>
          {isAdmin ? (
            <AdminForm compact action={saveResponseDays} submit="حفظ" fields={[
              { name: "days", label: `أيام العمل (الحالية: ${days})`, type: "number", placeholder: String(days) },
            ]} />
          ) : <p><b>{days}</b> أيام عمل</p>}
        </section>
      </div>

      <section className={s.panel}>
        <h2>دخول المستفيدين</h2>
        <div className={s.tableWrap}>
          <table className={s.table}>
            <thead><tr><th>المستفيد</th><th>البوابة</th>{isAdmin && <th></th>}</tr></thead>
            <tbody>
              {(bens || []).map((b) => {
                const l = linkOf.get(b.id);
                return (
                  <tr key={b.id}>
                    <td>{b.name}</td>
                    <td>{l?.linked ? <span className={`${s.pill} ${s.pOk}`}>له دخول</span> : l?.invited_email ? <span className={`${s.pill} ${s.pWait}`}>دُعي ({l.invited_email})</span> : <span className={`${s.pill} ${s.pOff}`}>لا دخول</span>}</td>
                    {isAdmin && <td>{l?.linked && <StatusButtons id={b.id} action={unlinkBeneficiary} options={[{ value: "unlink", label: "إلغاء الدخول", danger: true }]} />}</td>}
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </section>

      <section className={s.panel}>
        <h2>القوائم المنشورة للمستفيدين</h2>
        <p className={s.muted}>ملخص الإيرادات والمصروفات والموزَّع لفترة، يُحسب من دفتر الوقف عند النشر ولا يُعدَّل. يظهر في بوابة كل مستفيد، وبه تُستوفى القاعدة R13.</p>
        {isAdmin && (
          <div style={{ maxWidth: 560, marginBottom: "1rem" }}>
            <AdminForm action={publishStatement} submit="نشر للمستفيدين" fields={[
              { name: "from", label: "بداية الفترة", type: "date" },
              { name: "to", label: "نهاية الفترة", type: "date" },
              { name: "note", label: "ملاحظة للمستفيدين", type: "textarea", optional: true },
            ]} />
          </div>
        )}
        {statements?.length ? (
          <div className={s.tableWrap}>
            <table className={s.table}>
              <thead><tr><th>الفترة</th><th>الإيرادات</th><th>المصروفات</th><th>الموزَّع</th><th>نُشر</th>{isAdmin && <th></th>}</tr></thead>
              <tbody>
                {statements.map((x) => (
                  <tr key={x.id}>
                    <td>{fmtDate(x.period_start)} – {fmtDate(x.period_end)}{x.note && <div className={s.muted}>{x.note}</div>}</td>
                    <td className={s.num}>{SAR(x.income)}</td>
                    <td className={s.num}>{SAR(x.expenses)}</td>
                    <td className={s.num}>{SAR(x.distributed)}</td>
                    <td className={s.num}>{fmtDate(x.published_at)}</td>
                    {isAdmin && <td><StatusButtons id={x.id} action={withdrawStatement} options={[{ value: "withdrawn", label: "سحب", danger: true }]} /></td>}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : <p className={s.empty}>لم تُنشر قوائم بعد.</p>}
      </section>

      {closed.length > 0 && (
        <section className={s.panel}>
          <h2>طلبات مغلقة</h2>
          <div className={s.tableWrap}>
            <table className={s.table}>
              <thead><tr><th>الطلب</th><th>المستفيد</th><th>الرد</th><th>الحالة</th></tr></thead>
              <tbody>
                {closed.map((r) => {
                  const late = r.responded_at && new Date(Date.parse(r.responded_at) + 3 * 3600_000).toISOString().slice(0, 10) > r.due_date;
                  return (
                    <tr key={r.id}>
                      <td><b>{r.subject}</b> <span className={s.muted}>· {KIND_AR[r.kind]}</span></td>
                      <td>{(r.beneficiaries as unknown as { name: string } | null)?.name}</td>
                      <td style={{ whiteSpace: "pre-wrap" }}>{r.response}<div className={s.muted}>{r.responded_at ? fmtDate(r.responded_at) : ""}{late ? " · بعد المدة" : ""}</div></td>
                      <td><Pill map={REQ_STATUS} value={r.status} /></td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </section>
      )}
    </div>
  );
}
