import { createClient, getUser } from "@/lib/supabase/server";
import { notFound, redirect } from "next/navigation";
import Link from "next/link";
import { RecordChecks, assetChecks } from "@/components/dashboard/RecordChecks";
import { nowMs } from "@/lib/account";
import styles from "../assets.module.css";
import AdminForm from "@/components/platform/AdminForm";
import { addRevivalPlan, updateRevivalPlan } from "@/lib/revival-actions";

const KIND_AR: Record<string, string> = { lease: "تأجير", develop: "تطوير", substitute: "استبدال بإذن المحكمة", invest: "استثمار", other: "أخرى" };
const PLAN_STATUS: Record<string, string> = { active: "قائمة", completed: "مكتملة", abandoned: "متروكة" };

const CAT_AR: Record<string, string> = {
  real_estate: "عقاري",
  agricultural: "زراعي",
  investment: "مالي / أسهم",
  cash: "نقد",
};
const TX_AR: Record<string, string> = { income: "إيراد", expense: "مصروف", distribution: "توزيع" };
const STATUS_AR: Record<string, string> = { active: "نشط", maintenance: "صيانة", sold: "مباع", inactive: "غير نشط" };
const TASK_STATUS: Record<string, string> = { open: "مفتوحة", done: "مكتملة", cancelled: "ملغاة" };

export default async function AssetDetailPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const supabase = await createClient();
  const { data: { user } } = await getUser(supabase);
  if (!user) redirect("/login");

  const { data: profile } = await supabase.from("profiles").select("role").eq("id", user.id).single();
  const canWrite = ["admin", "supervisor"].includes(profile?.role || "");

  const { data: asset } = await supabase
    .from("assets")
    .select("*, waqfs(id, name)")
    .eq("id", id)
    .single();
  if (!asset) notFound();

  const [txs, tasks, docs, plans, decisions, valuations] = await Promise.all([
    supabase.from("transactions").select("*").eq("asset_id", id).order("transaction_date", { ascending: false }),
    supabase.from("maintenance_tasks").select("id, title, priority, status, due_date, created_at").eq("asset_id", id).order("created_at", { ascending: false }),
    supabase.from("documents").select("id, title, doc_type, doc_date, created_at").eq("asset_id", id).eq("status", "active").order("created_at", { ascending: false }),
    supabase.from("asset_revival_plans").select("id, kind, plan, target_date, status, progress_note, progress_on, outcome_note, closed_at, created_at, decisions(title)").eq("asset_id", id).order("created_at", { ascending: false }),
    supabase.from("decisions").select("id, title").eq("waqf_id", asset.waqf_id).eq("status", "approved").order("created_at", { ascending: false }).limit(50),
    // Every valuation recorded, kept by the database (migration 35)
    supabase.from("asset_valuations").select("id, valuation, valuation_date, valuer, recorded_at").eq("asset_id", id).order("recorded_at", { ascending: false }).limit(50),
  ]);
  // Idle for R30: a real-estate or agricultural asset held two years with no income in the last two
  const now = nowMs();
  const today = new Date(now + 3 * 3600_000).toISOString().slice(0, 10);
  const twoYearsAgo = new Date(now - 730 * 86_400_000).toISOString().slice(0, 10);
  const idle = asset.status !== "sold" && ["real_estate", "agricultural"].includes(asset.category) && asset.created_at.slice(0, 10) <= twoYearsAgo
    && !(txs.data || []).some((x) => x.type === "income" && x.transaction_date && x.transaction_date >= twoYearsAgo);
  const activePlan = (plans.data || []).find((x) => x.status === "active");

  const income = txs.data?.filter(t => t.type === "income").reduce((s, t) => s + Number(t.amount), 0) || 0;
  const expense = txs.data?.filter(t => t.type === "expense").reduce((s, t) => s + Number(t.amount), 0) || 0;
  const openTasks = tasks.data?.filter(t => t.status === "open").length || 0;

  return (
    <div className="fade-in">
      <div className={styles.header}>
        <div className={styles.titleInfo}>
          <h1>{asset.name}</h1>
          <p>
            {CAT_AR[asset.category] || asset.category} ·{" "}
            <Link href={`/dashboard/waqfs/${asset.waqf_id}`} style={{ color: "#8561AD" }}>
              {(asset.waqfs as any)?.name}
            </Link>
            {" "}· أُضيف {new Date(asset.created_at).toLocaleDateString("ar-SA")}
          </p>
        </div>
        <div className={styles.actions}>
          <Link href={`/dashboard/tasks?asset=${asset.id}`} className={styles.secBtn} style={{ textDecoration: "none" }}>
            سجل الصيانة ({openTasks.toLocaleString("ar-SA")} مفتوحة)
          </Link>
          {canWrite && (
            <Link href={`/dashboard/assets/edit/${asset.id}`} className="btn-primary" style={{ textDecoration: "none" }}>تعديل الأصل ✏️</Link>
          )}
        </div>
      </div>

      <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fill, minmax(180px, 1fr))", gap: "1rem", marginBottom: "1.5rem" }}>
        {[
          { label: "التقييم الحالي", value: Number(asset.valuation).toLocaleString() + " ر.س" },
          { label: "الحالة", value: STATUS_AR[asset.status] || asset.status },
          { label: "إجمالي الإيرادات", value: income.toLocaleString() + " ر.س" },
          { label: "إجمالي المصروفات", value: expense.toLocaleString() + " ر.س" },
          { label: "صافي الريع", value: (income - expense).toLocaleString() + " ر.س" },
          { label: "الموقع", value: asset.location || "غير محدد" },
          { label: "صفة الأصل", value: asset.asset_class === "disposable" ? "قابل للتصرف" : "موقوف" },
          { label: "رقم الصك", value: asset.deed_number || "—" },
          { label: "التسجيل لدى الهيئة", value: asset.gaw_asset_ref || "—" },
          { label: "آخر تقييم", value: asset.valuation_date ? new Date(asset.valuation_date).toLocaleDateString("ar-SA-u-nu-latn") + (asset.valuer ? ` · ${asset.valuer}` : "") : "—" },
        ].map((c) => (
          <div key={c.label} className="glass-card" style={{ padding: "1rem", textAlign: "center" }}>
            <div style={{ fontSize: "1.1rem", fontWeight: 700 }}>{c.value}</div>
            <div style={{ fontSize: "0.8rem", color: "var(--text-muted)" }}>{c.label}</div>
          </div>
        ))}
      </div>

      <RecordChecks checks={assetChecks(asset, nowMs())} />

      {(idle || (plans.data || []).length > 0) && (
        <div className="glass-card" style={{ padding: "1.5rem", marginBottom: "1.5rem", borderTop: `3px solid ${idle && !(activePlan && activePlan.target_date >= today) ? "#DC2626" : "#8561AD"}` }}>
          <h3 style={{ marginTop: 0 }}>خطة الإحياء (القاعدة R30)</h3>
          {idle && (
            <p style={{ color: "var(--text-muted)", marginTop: 0 }}>
              لا دخل مسجل لهذا الأصل منذ سنتين، فهو أصل معطل. يلزمه خطة إحياء قائمة لم يتجاوز موعدها المستهدف.
              {activePlan && activePlan.target_date < today && <b style={{ color: "#DC2626" }}> تجاوزت الخطة القائمة موعدها: أقفلها وافتح خطة جديدة بموعد واقعي.</b>}
            </p>
          )}
          {(plans.data || []).map((x) => (
            <div key={x.id} style={{ borderTop: "1px solid #f0f0f0", padding: "0.75rem 0" }}>
              <div style={{ display: "flex", gap: "0.75rem", flexWrap: "wrap", alignItems: "center" }}>
                <strong>{KIND_AR[x.kind] || x.kind}</strong>
                <span style={{ fontSize: "0.8rem", color: x.status === "active" ? (x.target_date < today ? "#DC2626" : "#8561AD") : "var(--text-muted)" }}>
                  {PLAN_STATUS[x.status]} · الموعد المستهدف {x.target_date}{x.status === "active" && x.target_date < today ? " (متجاوز)" : ""}
                </span>
                {(x.decisions as unknown as { title: string } | null)?.title && <span style={{ fontSize: "0.8rem", color: "var(--text-muted)" }}>بقرار: {(x.decisions as unknown as { title: string }).title}</span>}
              </div>
              <p style={{ margin: "0.35rem 0", whiteSpace: "pre-wrap" }}>{x.plan}</p>
              {x.progress_note && <p style={{ margin: "0.25rem 0", fontSize: "0.85rem" }}>آخر تقدم ({x.progress_on}): {x.progress_note}</p>}
              {x.outcome_note && <p style={{ margin: "0.25rem 0", fontSize: "0.85rem" }}>النتيجة: {x.outcome_note}</p>}
              {canWrite && x.status === "active" && (
                <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(240px, 1fr))", gap: "1rem", marginTop: "0.5rem" }}>
                  <details><summary style={{ cursor: "pointer", color: "#8561AD" }}>تسجيل تقدم</summary>
                    <AdminForm compact action={updateRevivalPlan} hidden={{ id: x.id, step: "progress" }} submit="حفظ" fields={[{ name: "note", label: "ما تم", type: "textarea" }]} />
                  </details>
                  <details><summary style={{ cursor: "pointer", color: "#15803D" }}>إقفال الخطة</summary>
                    <AdminForm compact action={updateRevivalPlan} hidden={{ id: x.id }} submit="إقفال" fields={[
                      { name: "step", label: "النتيجة", type: "select", options: [["completed", "اكتملت (عاد الأصل للاستخدام)"], ["abandoned", "تُركت (تُفتح خطة بديلة)"]] },
                      { name: "note", label: "ما الذي تحقق", type: "textarea" },
                    ]} />
                  </details>
                </div>
              )}
            </div>
          ))}
          {canWrite && !activePlan && asset.status !== "sold" && (
            <div style={{ maxWidth: 560, marginTop: "0.75rem" }}>
              <AdminForm action={addRevivalPlan} hidden={{ asset_id: asset.id }} submit="حفظ الخطة" fields={[
                { name: "kind", label: "طريقة الإحياء", type: "select", options: Object.entries(KIND_AR) },
                { name: "plan", label: "الخطة: ما سيُفعل، ومن يتولاه، وكيف يُموَّل", type: "textarea" },
                { name: "target_date", label: "الموعد المستهدف لعودة الأصل للاستخدام", type: "date" },
                { name: "decision_id", label: "قرار المجلس المعتمد للخطة", type: "select", options: [["", "— دون قرار —"], ...(decisions.data || []).map((d) => [d.id, d.title] as [string, string])] },
              ]} />
            </div>
          )}
        </div>
      )}

      <div className="glass-card" style={{ padding: "1.5rem", marginBottom: "1.5rem" }}>
        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
          <h3 style={{ marginTop: 0 }}>الحركات المالية ({txs.data?.length || 0})</h3>
          {canWrite && (
            <Link href="/dashboard/finance/add" className="btn-outline" style={{ fontSize: "0.8rem", padding: "0.3rem 0.8rem", textDecoration: "none" }}>
              تسجيل معاملة +
            </Link>
          )}
        </div>
        {txs.data && txs.data.length > 0 ? (
          <table className={styles.table}>
            <thead>
              <tr><th>النوع</th><th>المبلغ</th><th>الوصف</th><th>التاريخ</th><th>المرجع</th></tr>
            </thead>
            <tbody>
              {txs.data.map((t) => (
                <tr key={t.id}>
                  <td><span className={`${styles.status} ${t.type === "income" ? styles.active : ""}`}>{TX_AR[t.type] || t.type}{t.is_yield ? "" : " (أصل)"}</span></td>
                  <td style={{ color: t.type === "income" ? "#10B981" : "#EF4444", fontWeight: "bold" }}>
                    {t.type === "income" ? "+" : "-"}{Number(t.amount).toLocaleString()}
                  </td>
                  <td>{t.description || "—"}</td>
                  <td>{new Date(t.transaction_date).toLocaleDateString("ar-SA")}</td>
                  <td>{t.reference_no || "—"}</td>
                </tr>
              ))}
            </tbody>
          </table>
        ) : <p style={{ color: "var(--text-muted)" }}>لا توجد حركات مالية مسجلة على هذا الأصل.</p>}
      </div>

      {(valuations.data || []).length > 0 && (
        <div className="glass-card" style={{ padding: "1.5rem", marginBottom: "1.5rem" }}>
          <h3 style={{ marginTop: 0 }}>سجل التقييمات ({valuations.data!.length})</h3>
          <p style={{ color: "var(--text-muted)", fontSize: "0.82rem", marginTop: 0 }}>كل تقييم سُجّل لهذا الأصل، يحفظه النظام ولا يُعدَّل ولا يُحذف.</p>
          <table className={styles.table}>
            <thead><tr><th>القيمة</th><th>تاريخ التقييم</th><th>المقيّم</th><th>سُجّل في</th><th>التغير</th></tr></thead>
            <tbody>
              {valuations.data!.map((v, i, all) => {
                const prev = all[i + 1];
                const change = prev && Number(prev.valuation) > 0 ? ((Number(v.valuation) - Number(prev.valuation)) / Number(prev.valuation)) * 100 : null;
                return (
                  <tr key={v.id}>
                    <td style={{ fontWeight: 700 }}>{Number(v.valuation).toLocaleString("en-US")} ر.س</td>
                    <td>{v.valuation_date ? new Date(v.valuation_date + "T00:00:00Z").toLocaleDateString("ar-SA-u-nu-latn", { timeZone: "UTC" }) : "—"}</td>
                    <td>{v.valuer || "—"}</td>
                    <td>{new Date(v.recorded_at).toLocaleDateString("ar-SA-u-nu-latn")}</td>
                    <td style={{ color: change === null ? undefined : change >= 0 ? "#10B981" : "#EF4444" }}>{change === null ? "—" : `${change >= 0 ? "+" : ""}${change.toFixed(1)}%`}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}

      <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: "1.5rem" }}>
        <div className="glass-card" style={{ padding: "1.5rem" }}>
          <h3 style={{ marginTop: 0 }}>مهام الصيانة ({tasks.data?.length || 0})</h3>
          {tasks.data && tasks.data.length > 0 ? tasks.data.map((t) => (
            <div key={t.id} style={{ display: "flex", justifyContent: "space-between", padding: "0.5rem 0", borderBottom: "1px solid #f0f0f0" }}>
              <span style={{ textDecoration: t.status === "done" ? "line-through" : "none" }}>{t.title}</span>
              <span style={{ color: t.status === "open" ? "#F59E0B" : "#10B981", fontSize: "0.85rem" }}>
                {TASK_STATUS[t.status] || t.status}{t.due_date ? ` · ${new Date(t.due_date).toLocaleDateString("ar-SA")}` : ""}
              </span>
            </div>
          )) : <p style={{ color: "var(--text-muted)" }}>لا مهام مسجلة.</p>}
        </div>

        <div className="glass-card" style={{ padding: "1.5rem" }}>
          <h3 style={{ marginTop: 0 }}>المستندات ({docs.data?.length || 0})</h3>
          {docs.data && docs.data.length > 0 ? docs.data.map((d) => (
            <div key={d.id} style={{ display: "flex", justifyContent: "space-between", padding: "0.5rem 0", borderBottom: "1px solid #f0f0f0" }}>
              <span>{d.title}</span>
              <span style={{ color: "var(--text-muted)", fontSize: "0.85rem" }}>{d.doc_type}{d.doc_date ? ` · ${d.doc_date}` : ""}</span>
            </div>
          )) : <p style={{ color: "var(--text-muted)" }}>لا مستندات مرفوعة لهذا الأصل.</p>}
        </div>
      </div>

      <p style={{ marginTop: "1.5rem" }}>
        <Link href="/dashboard/assets" style={{ color: "#8561AD" }}>← العودة لسجل الأصول</Link>
      </p>
    </div>
  );
}
