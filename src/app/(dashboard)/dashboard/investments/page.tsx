import { createClient, getUser } from "@/lib/supabase/server";
import { getWaqfScope, scopeQuery } from "@/lib/waqf-scope";
import ModuleForm from "@/components/dashboard/ModuleForm";
import StatusButtons from "@/components/dashboard/StatusButtons";
import { addInvestment, setInvestmentStatus } from "@/app/actions";
import AdminForm from "@/components/platform/AdminForm";
import { updateInvestment } from "@/lib/money-actions";
import styles from "../assets/assets.module.css";

const TYPE_AR: Record<string, string> = { fund: "صناديق استثمارية", sukuk: "صكوك دين", stocks: "أسهم عامة", deposit: "ودائع", other: "أخرى" };
const RISK_AR: Record<string, { label: string; color: string }> = {
  low: { label: "منخفض", color: "#10B981" },
  medium: { label: "متوسط", color: "#F59E0B" },
  high: { label: "مرتفع", color: "#EF4444" },
};
const STATUS_AR: Record<string, string> = { active: "نشط", exited: "مُتخارج منه", suspended: "معلق" };

export default async function InvestmentsPage() {
  const supabase = await createClient();
  const { data: { user } } = await getUser(supabase);
  const { data: profile } = await supabase.from("profiles").select("role, is_platform_admin").eq("id", user?.id).single();
  const canWrite = ["admin", "supervisor"].includes(profile?.role || "");
  const scope = profile?.is_platform_admin ? await getWaqfScope() : null;

  const yearAgo = new Date(Date.now() - 365 * 86_400_000).toISOString().slice(0, 10);
  const [{ data: investments }, { data: income }] = await Promise.all([
    scopeQuery(supabase.from("investments").select("*"), scope).order("created_at", { ascending: false }),
    // Real income recorded against each investment in the last 12 months (migration 31)
    scopeQuery(supabase.from("transactions").select("investment_id, amount").eq("type", "income").not("investment_id", "is", null).gte("transaction_date", yearAgo), scope),
  ]);
  const earned = new Map<string, number>();
  (income || []).forEach((x: { investment_id: string; amount: number }) => earned.set(x.investment_id, (earned.get(x.investment_id) || 0) + Number(x.amount || 0)));

  const active = (investments || []).filter(i => i.status === "active");
  const totalVal = active.reduce((s, i) => s + Number(i.valuation || 0), 0);
  const weightedReturn = totalVal > 0
    ? active.reduce((s, i) => s + Number(i.valuation || 0) * Number(i.expected_return || 0), 0) / totalVal
    : 0;
  const earnedActive = active.reduce((s, i) => s + (earned.get(i.id) || 0), 0);
  const realised = totalVal > 0 ? (earnedActive / totalVal) * 100 : null;

  return (
    <div className="fade-in">
      <div className={styles.header}>
        <div className={styles.titleInfo}>
          <h1>محافظ الاستثمار الوقفية</h1>
          <p>إدارة المحافظ والصكوك والأدوات المالية المستثمرة لتعظيم ريع الأوقاف.</p>
        </div>
        <div className={styles.actions}>
          {canWrite && (
            <ModuleForm
              action={addInvestment}
              triggerLabel="إضافة استثمار +"
              fields={[
                { name: "name", label: "اسم المحفظة / الأداة", required: true, placeholder: "مثال: صندوق الإنماء العقاري" },
                { name: "type", label: "التصنيف", type: "select", required: true, options: Object.entries(TYPE_AR).map(([value, label]) => ({ value, label })) },
                { name: "valuation", label: "القيمة الحالية (ر.س)", type: "number", required: true, step: "any" },
                { name: "expected_return", label: "العائد المتوقع % سنوي", type: "number", step: "any" },
                { name: "risk_level", label: "مستوى المخاطر", type: "select", required: true, options: Object.entries(RISK_AR).map(([value, r]) => ({ value, label: r.label })) },
              ]}
            />
          )}
        </div>
      </div>

      <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(160px, 1fr))", gap: "1rem", marginTop: "1.5rem" }}>
        {[
          { label: "إجمالي المحافظ النشطة", value: `${Math.round(totalVal).toLocaleString()} ر.س`, color: "#8561AD" },
          { label: "العائد المتوقع المرجّح (مُدخل)", value: `${weightedReturn.toFixed(1)}٪`, color: "#10B981" },
          { label: "الدخل الفعلي خلال 12 شهراً", value: `${Math.round(earnedActive).toLocaleString()} ر.س${realised === null ? "" : ` (${realised.toFixed(1)}٪)`}`, color: "#0EA5E9" },
          { label: "عدد الاستثمارات", value: active.length, color: "#3B82F6" },
        ].map(s => (
          <div key={s.label} className="glass-card" style={{ padding: "1rem 1.25rem", borderTop: `3px solid ${s.color}` }}>
            <div style={{ fontSize: "1.2rem", fontWeight: 800 }}>{s.value}</div>
            <div style={{ fontSize: "0.78rem", color: "var(--text-muted)" }}>{s.label}</div>
          </div>
        ))}
      </div>

      <div className={`${styles.ledgerContainer} glass-card`} style={{ marginTop: "1.5rem" }}>
        <table className={styles.table}>
          <thead>
            <tr><th>الرمز</th><th>اسم المحفظة / الأداة</th><th>التصنيف</th><th>القيمة الحالية</th><th>العائد المتوقع</th><th>الدخل الفعلي (12 شهراً)</th><th>المخاطر</th><th>الحالة</th>{canWrite && <th>إجراء</th>}</tr>
          </thead>
          <tbody>
            {investments && investments.length > 0 ? investments.map(inv => {
              const risk = RISK_AR[inv.risk_level] || RISK_AR.low;
              return (
                <tr key={inv.id}>
                  <td><code className={styles.code}>{inv.id.split("-")[0]}</code></td>
                  <td><strong>{inv.name}</strong></td>
                  <td>{TYPE_AR[inv.type] || inv.type}</td>
                  <td style={{ fontWeight: 700 }}>{Number(inv.valuation).toLocaleString()} ر.س{inv.valuation_date && <div style={{ fontSize: "0.72rem", color: "var(--text-muted)", fontWeight: 400 }}>قُيّم {inv.valuation_date}</div>}</td>
                  <td style={{ color: "#10B981", fontWeight: 700 }}>{inv.expected_return ? `${inv.expected_return}٪ سنوي` : "—"}</td>
                  <td style={{ fontWeight: 700 }}>{earned.get(inv.id) ? `${Math.round(earned.get(inv.id)!).toLocaleString()} ر.س` : "—"}{earned.get(inv.id) && Number(inv.valuation) > 0 ? <div style={{ fontSize: "0.72rem", color: "var(--text-muted)", fontWeight: 400 }}>{((earned.get(inv.id)! / Number(inv.valuation)) * 100).toFixed(1)}٪ من القيمة</div> : null}</td>
                  <td><span style={{ color: risk.color, fontWeight: 700 }}>{risk.label}</span></td>
                  <td>{STATUS_AR[inv.status] || inv.status}</td>
                  {canWrite && (
                    <td>
                      {inv.status === "active" && (
                        <StatusButtons id={inv.id} action={setInvestmentStatus} options={[
                          { value: "exited", label: "تخارج" },
                          { value: "suspended", label: "تعليق", danger: true },
                        ]} />
                      )}
                      {inv.status === "suspended" && (
                        <StatusButtons id={inv.id} action={setInvestmentStatus} options={[{ value: "active", label: "إعادة تفعيل" }]} />
                      )}
                      {inv.status !== "exited" && (
                        <details style={{ marginTop: "0.4rem" }}><summary style={{ cursor: "pointer", color: "#8561AD", fontSize: "0.78rem", fontWeight: 700 }}>تحديث التقييم</summary>
                          <AdminForm compact action={updateInvestment} hidden={{ id: inv.id }} submit="حفظ" fields={[
                            { name: "valuation", label: "القيمة الحالية (ر.س)", type: "number", defaultValue: String(inv.valuation ?? 0) },
                            { name: "valuation_date", label: "تاريخ التقييم", type: "date", optional: true, defaultValue: inv.valuation_date || "" },
                            { name: "expected_return", label: "العائد المتوقع % سنوي", type: "number", optional: true, defaultValue: inv.expected_return == null ? "" : String(inv.expected_return) },
                            { name: "risk_level", label: "المخاطر", type: "select", options: Object.entries(RISK_AR).map(([v, r]) => [v, r.label] as [string, string]), defaultValue: inv.risk_level || "low" },
                          ]} />
                        </details>
                      )}
                    </td>
                  )}
                </tr>
              );
            }) : (
              <tr><td colSpan={9} style={{ textAlign: "center", padding: "2rem", color: "var(--text-muted)" }}>لا توجد استثمارات مسجلة بعد.</td></tr>
            )}
          </tbody>
        </table>
      </div>
    </div>
  );
}
