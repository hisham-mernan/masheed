import Link from "next/link";
import { createClient, getUser } from "@/lib/supabase/server";
import { getWaqfScope } from "@/lib/waqf-scope";
import { nowMs } from "@/lib/account";
import { loadCompliance } from "@/lib/compliance/load";
import { closedFiscalYear } from "@/lib/compliance/evaluate";
import AdminForm from "@/components/platform/AdminForm";
import StatusButtons from "@/components/dashboard/StatusButtons";
import ConditionLogForm from "@/components/dashboard/ConditionLogForm";
import { PageHead, Pill, s } from "@/components/platform/ui";
import { addAmendment, addCondition, addPurpose, removeCondition, removePurpose, saveDeedSchedule } from "@/lib/waqf-profile-actions";

export const metadata = { title: "صك الوقف وشروط الواقف | مَشيد" };

const CATEGORY_AR: Record<string, string> = { distribution: "التوزيع", nazirship: "النظارة", investment: "الاستثمار", asset: "الأصول", beneficiary: "المستفيدون", other: "أخرى" };
const KIND_AR: Record<string, string> = { amendment: "تعديل", interpretation: "تفسير", reconciliation: "توفيق" };
const BY_AR: Record<string, string> = { founder: "الواقف", court: "المحكمة" };
const COND_STATUS: Record<string, [string, string]> = { active: ["ساري", "pOk"], amended: ["معدّل", "pWait"], removed: ["محذوف", "pOff"] };
const RULE_STATUS: Record<string, [string, string]> = { met: ["مستوفاة", "pOk"], partial: ["جزئياً", "pWait"], missing: ["ناقصة", "pOff"], failed: ["غير مستوفاة", "pBad"], expired: ["منتهية", "pBad"], na: ["لا تنطبق", "pOff"] };
const MONTHS = ["يناير", "فبراير", "مارس", "أبريل", "مايو", "يونيو", "يوليو", "أغسطس", "سبتمبر", "أكتوبر", "نوفمبر", "ديسمبر"];
const fmtDate = (iso: string) => new Date(iso + "T00:00:00Z").toLocaleDateString("ar-SA-u-nu-latn", { dateStyle: "medium", timeZone: "UTC" });

export default async function DeedPage({ searchParams }: { searchParams: Promise<{ year?: string }> }) {
  const { year: yearParam } = await searchParams;
  const supabase = await createClient();
  const { data: { user } } = await getUser(supabase);
  const { data: profile } = await supabase.from("profiles").select("role, waqf_id, is_platform_admin").eq("id", user?.id).single();
  const scope = profile?.is_platform_admin ? await getWaqfScope() : null;
  const waqfId = scope && scope !== "all" ? scope : profile?.waqf_id;
  const canEdit = profile?.role === "admin" || !!profile?.is_platform_admin;

  if (!waqfId) {
    return (
      <div className="fade-in">
        <PageHead title="صك الوقف وشروط الواقف" />
        <div className={`${s.alert} ${s.alertInfo}`}>{scope === "all" ? "اختر وقفاً محدداً من المبدّل." : "لا يوجد وقف مرتبط بحسابك."}</div>
      </div>
    );
  }

  const [{ data: waqf }, { data: purposes }, { data: conditions }, { data: amendments }, { data: bens }, compliance] = await Promise.all([
    supabase.from("waqfs").select("total_shares, fiscal_year_end_month, distribution_months, deed_number, deed_date").eq("id", waqfId).single(),
    supabase.from("waqf_purposes").select("id, name, share_pct, description").eq("waqf_id", waqfId).eq("status", "active").order("created_at"),
    supabase.from("waqf_conditions").select("id, clause_no, text, category, status").eq("waqf_id", waqfId).neq("status", "removed").order("clause_no"),
    supabase.from("waqf_deed_amendments").select("id, kind, decided_by, decided_at, reason, court_ref, new_deed_ref, waqf_conditions(clause_no)").eq("waqf_id", waqfId).order("decided_at", { ascending: false }),
    supabase.from("beneficiaries").select("beneficiary_class, shares_owned").eq("waqf_id", waqfId).eq("status", "active"),
    loadCompliance(supabase, waqfId, nowMs()),
  ]);

  const endMonth = waqf?.fiscal_year_end_month || 12;
  const lastClosed = closedFiscalYear(nowMs() + 3 * 3600_000, endMonth).label;
  const year = Number(yearParam) >= 2000 && Number(yearParam) <= lastClosed + 1 ? Number(yearParam) : lastClosed;
  const active = (conditions || []).filter((c) => c.status === "active");
  const { data: log } = await supabase.from("waqf_condition_log").select("condition_id, applied, reason, amendment_id").eq("waqf_id", waqfId).eq("fiscal_year", year);

  const total = Number(waqf?.total_shares || 0);
  const held = (name: string) => (bens || []).filter((b) => b.beneficiary_class?.trim().toLowerCase() === name.trim().toLowerCase()).reduce((sum, b) => sum + Number(b.shares_owned || 0), 0);
  const known = new Set((purposes || []).map((p) => p.name.trim().toLowerCase()));
  const unclassified = (bens || []).filter((b) => !b.beneficiary_class || !known.has(b.beneficiary_class.trim().toLowerCase())).length;
  const usedPct = (purposes || []).reduce((sum, p) => sum + Number(p.share_pct || 0), 0);
  const rules = ["R06", "R09", "R08", "G02"].map((code) => compliance?.results.find((r) => r.rule.code === code)).filter(Boolean);

  return (
    <div className="fade-in" style={{ display: "flex", flexDirection: "column", gap: "1.5rem" }}>
      <PageHead
        title="صك الوقف وشروط الواقف"
        lead="مصارف الوقف وحصصها، وشروط الواقف بنوداً، وقرارات التعديل والتفسير، وسجل سنوي بتطبيق كل شرط. منها تُفحص قواعد الصرف والخروج عن الشروط."
        action={<Link href="/dashboard/compliance/rules" className={`${s.btn} ${s.btnGhost}`}>مؤشر الامتثال</Link>}
      />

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
        <h2>السنة المالية وموعد التوزيع</h2>
        <p>تنتهي السنة المالية بنهاية {MONTHS[endMonth - 1]}، ويوزَّع الريع خلال {waqf?.distribution_months || 3} أشهر بعدها ما لم يحدد الصك موعداً آخر.</p>
        {canEdit && (
          <div style={{ maxWidth: 520 }}>
            <AdminForm compact action={saveDeedSchedule} submit="حفظ" fields={[
              { name: "fiscal_year_end_month", label: "شهر نهاية السنة المالية", type: "select", options: [[String(endMonth), MONTHS[endMonth - 1]], ...MONTHS.map((m, i) => [String(i + 1), m] as [string, string]).filter(([v]) => v !== String(endMonth))] },
              { name: "distribution_months", label: "مدة التوزيع بعد نهاية السنة (بالأشهر)", type: "select", options: [[String(waqf?.distribution_months || 3), String(waqf?.distribution_months || 3)], ...[1, 2, 3, 4, 6, 9, 12].filter((n) => n !== (waqf?.distribution_months || 3)).map((n) => [String(n), String(n)] as [string, string])] },
            ]} />
          </div>
        )}
      </section>

      <section className={s.panel}>
        <h2>مصارف الوقف</h2>
        <p>كل مصرف كما سماه الصك، وحصته من الريع إن حددها. يُصنَّف كل مستفيد على مصرف، وتُقارن أسهم مستفيدي المصرف بحصته. المجموع الحالي {usedPct}%.</p>
        <div className={s.tableWrap}>
          <table className={s.table}>
            <thead><tr><th>المصرف</th><th>حصته في الصك</th><th>أسهم مستفيديه</th><th>المطابقة</th>{canEdit && <th></th>}</tr></thead>
            <tbody>
              {purposes?.length ? purposes.map((p) => {
                const h = held(p.name);
                const actual = total > 0 ? (h / total) * 100 : 0;
                const ok = p.share_pct === null || Math.abs(actual - Number(p.share_pct)) <= 0.5;
                return (
                  <tr key={p.id}>
                    <td><b>{p.name}</b>{p.description && <div className={s.muted}>{p.description}</div>}</td>
                    <td className={s.num}>{p.share_pct === null ? "غير محددة" : `${Number(p.share_pct)}%`}</td>
                    <td className={s.num}>{h.toLocaleString("en-US")} سهم ({actual.toFixed(1)}%)</td>
                    <td><span className={`${s.pill} ${ok ? s.pOk : s.pBad}`}>{ok ? "مطابقة" : "غير مطابقة"}</span></td>
                    {canEdit && <td><StatusButtons id={p.id} action={removePurpose} options={[{ value: "removed", label: "إزالة", danger: true }]} /></td>}
                  </tr>
                );
              }) : <tr><td colSpan={canEdit ? 5 : 4} className={s.empty}>لم تُسجّل مصارف الوقف بعد.</td></tr>}
            </tbody>
          </table>
        </div>
        {unclassified > 0 && <div className={`${s.alert} ${s.alertWarn}`} style={{ marginTop: "0.75rem" }}>{unclassified} مستفيد نشط غير مصنف على مصرف من الصك. عدّل «فئة الاستحقاق» في ملفه.</div>}
        {canEdit && (
          <details style={{ marginTop: "1rem" }}>
            <summary className={s.label} style={{ cursor: "pointer" }}>إضافة مصرف</summary>
            <div style={{ marginTop: "1rem", maxWidth: 560 }}>
              <AdminForm action={addPurpose} submit="إضافة المصرف" fields={[
                { name: "name", label: "اسم المصرف كما في الصك", placeholder: "مثال: الذرية، طلاب العلم" },
                { name: "share_pct", label: "حصته من الريع (%)", optional: true, type: "number", placeholder: "اتركها فارغة إن لم يحددها الصك" },
                { name: "description", label: "وصف أو شروط الاستحقاق", type: "textarea", optional: true },
              ]} />
            </div>
          </details>
        )}
      </section>

      <section className={s.panel}>
        <h2>شروط الواقف</h2>
        <p>{waqf?.deed_number ? `من الصك رقم ${waqf.deed_number}${waqf.deed_date ? ` بتاريخ ${fmtDate(waqf.deed_date)}` : ""}.` : "أدخل رقم الصك وتاريخه في ملف الوقف."} يبقى البند المعدّل في السجل، ويضاف نصه الجديد بنداً مستقلاً.</p>
        <div className={s.tableWrap}>
          <table className={s.table}>
            <thead><tr><th>البند</th><th>النص</th><th>النوع</th><th>الحالة</th>{canEdit && <th></th>}</tr></thead>
            <tbody>
              {conditions?.length ? conditions.map((c) => (
                <tr key={c.id}>
                  <td className={s.num}>{c.clause_no}</td>
                  <td style={{ minWidth: 240 }}>{c.text}</td>
                  <td>{CATEGORY_AR[c.category]}</td>
                  <td><Pill map={COND_STATUS} value={c.status} /></td>
                  {canEdit && <td>{c.status === "active" && <StatusButtons id={c.id} action={removeCondition} options={[{ value: "removed", label: "حذف", danger: true }]} />}</td>}
                </tr>
              )) : <tr><td colSpan={canEdit ? 5 : 4} className={s.empty}>لم تُسجّل شروط الواقف بعد.</td></tr>}
            </tbody>
          </table>
        </div>
        {canEdit && (
          <details style={{ marginTop: "1rem" }}>
            <summary className={s.label} style={{ cursor: "pointer" }}>إضافة شرط</summary>
            <div style={{ marginTop: "1rem", maxWidth: 640 }}>
              <AdminForm action={addCondition} submit="إضافة الشرط" fields={[
                { name: "clause_no", label: "رقم البند", type: "number", placeholder: String((conditions || []).reduce((m, c) => Math.max(m, c.clause_no), 0) + 1) },
                { name: "category", label: "نوع الشرط", type: "select", options: Object.entries(CATEGORY_AR) },
                { name: "text", label: "نص الشرط كما في الصك", type: "textarea" },
              ]} />
            </div>
          </details>
        )}
      </section>

      <section className={s.panel}>
        <h2>قرارات التعديل والتفسير</h2>
        <p>كل تعديل أو تفسير أو توفيق بين الشروط، ومن أصدره. قرار المحكمة يحمل رقمه. السجل لا يُعدّل بعد حفظه.</p>
        <div className={s.tableWrap}>
          <table className={s.table}>
            <thead><tr><th>التاريخ</th><th>النوع</th><th>البند</th><th>صدر من</th><th>السبب</th></tr></thead>
            <tbody>
              {amendments?.length ? amendments.map((a) => (
                <tr key={a.id}>
                  <td className={s.num}>{fmtDate(a.decided_at)}</td>
                  <td>{KIND_AR[a.kind]}</td>
                  <td className={s.num}>{(a.waqf_conditions as unknown as { clause_no: number } | null)?.clause_no ?? "—"}</td>
                  <td>{BY_AR[a.decided_by]}{a.court_ref && <div className={s.muted}>{a.court_ref}</div>}</td>
                  <td>{a.reason}{a.new_deed_ref && <div className={s.muted}>الصك الجديد: {a.new_deed_ref}</div>}</td>
                </tr>
              )) : <tr><td colSpan={5} className={s.empty}>لا قرارات مسجلة.</td></tr>}
            </tbody>
          </table>
        </div>
        {canEdit && (
          <details style={{ marginTop: "1rem" }}>
            <summary className={s.label} style={{ cursor: "pointer" }}>تسجيل قرار</summary>
            <div style={{ marginTop: "1rem", maxWidth: 640 }}>
              <AdminForm action={addAmendment} submit="تسجيل القرار" fields={[
                { name: "kind", label: "النوع", type: "select", options: Object.entries(KIND_AR) },
                { name: "condition_id", label: "البند المعني", type: "select", options: [["", "— الصك عموماً —"], ...active.map((c) => [c.id, `البند ${c.clause_no}`] as [string, string])] },
                { name: "decided_by", label: "صدر من", type: "select", options: Object.entries(BY_AR) },
                { name: "decided_at", label: "تاريخ القرار", type: "date" },
                { name: "court_ref", label: "رقم قرار المحكمة", optional: true },
                { name: "new_deed_ref", label: "رقم الصك المعدل", optional: true },
                { name: "reason", label: "سبب القرار", type: "textarea" },
              ]} />
            </div>
          </details>
        )}
      </section>

      <section className={s.panel} id="log">
        <h2>سجل تطبيق الشروط — السنة المالية {year}</h2>
        <p>لكل شرط ساري: هل طُبّق في السنة؟ وإن لم يُطبّق، فلماذا وبأي قرار. يدخل في التقرير السنوي.</p>
        <div style={{ display: "flex", gap: "0.5rem", flexWrap: "wrap", marginBottom: "1rem" }}>
          {[lastClosed - 1, lastClosed, lastClosed + 1].map((y) => (
            <Link key={y} href={`?year=${y}#log`} className={`${s.btn} ${s.btnSm} ${y === year ? "" : s.btnGhost}`}>{y}{y === lastClosed + 1 ? " (الجارية)" : ""}</Link>
          ))}
        </div>
        {!active.length ? <p className={s.empty}>سجّل شروط الواقف أولاً.</p>
          : canEdit ? (
            <ConditionLogForm
              key={year}
              year={year}
              conditions={active}
              entries={log || []}
              amendments={(amendments || []).map((a) => ({ id: a.id, label: `${KIND_AR[a.kind]} من ${BY_AR[a.decided_by]} · ${fmtDate(a.decided_at)}${a.court_ref ? ` · ${a.court_ref}` : ""}` }))}
            />
          ) : (
            <div className={s.tableWrap}>
              <table className={s.table}>
                <tbody>
                  {active.map((c) => {
                    const e = (log || []).find((l) => l.condition_id === c.id);
                    return <tr key={c.id}><td className={s.num}>{c.clause_no}</td><td>{c.text}</td><td>{!e ? "—" : e.applied ? "طُبّق" : `لم يُطبّق: ${e.reason}`}</td></tr>;
                  })}
                </tbody>
              </table>
            </div>
          )}
      </section>
    </div>
  );
}
