import Link from "next/link";
import { createClient, getUser } from "@/lib/supabase/server";
import { addTransaction } from "@/app/actions";
import { getWaqfScope, scopeQuery } from "@/lib/waqf-scope";
import { nowMs } from "@/lib/account";
import SubmitButton from "@/components/SubmitButton";

const field: React.CSSProperties = { padding: "0.75rem", borderRadius: "6px", border: "1px solid var(--border-color)", background: "var(--bg-main)", color: "var(--text-main)", width: "100%" };
const label: React.CSSProperties = { fontWeight: 600, color: "var(--text-main)" };
const col: React.CSSProperties = { display: "flex", flexDirection: "column", gap: "0.5rem", minWidth: 0 };
const grid: React.CSSProperties = { display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(220px, 1fr))", gap: "1.25rem" };

export default async function AddTransactionPage({ searchParams }: { searchParams: Promise<{ error?: string }> }) {
  const { error } = await searchParams;
  const supabase = await createClient();
  const { data: { user } } = await getUser(supabase);
  const { data: profile } = await supabase.from("profiles").select("is_platform_admin").eq("id", user?.id).single();
  const scope = profile?.is_platform_admin ? await getWaqfScope() : null;
  const [{ data: assets }, { data: budgets }, { data: accounts }, { data: investments }, { data: tasks }] = await Promise.all([
    scopeQuery(supabase.from("assets").select("id, name"), scope).order("name"),
    scopeQuery(supabase.from("budgets").select("id, name, period"), scope).eq("status", "active").order("created_at", { ascending: false }),
    scopeQuery(supabase.from("waqf_bank_accounts").select("id, bank_name, iban, purpose"), scope).eq("status", "active").order("created_at"),
    scopeQuery(supabase.from("investments").select("id, name"), scope).eq("status", "active").order("name"),
    scopeQuery(supabase.from("maintenance_tasks").select("id, title"), scope).neq("status", "cancelled").order("created_at", { ascending: false }).limit(100),
  ]);
  const today = new Date(nowMs() + 3 * 3600_000).toISOString().slice(0, 10);

  return (
    <div className="fade-in" style={{ padding: "2rem", maxWidth: "820px", margin: "0 auto" }}>
      <div style={{ marginBottom: "2rem" }}>
        <h1 style={{ fontSize: "1.75rem", marginBottom: "0.5rem", color: "var(--text-main)" }}>تسجيل معاملة مالية جديدة</h1>
        <p style={{ color: "var(--text-muted)" }}>إيرادات (إيجارات، عوائد، تبرعات) أو مصروفات (صيانة، تشغيل، أتعاب) مع الحساب البنكي الذي مرت عبره.</p>
      </div>

      {error && <div role="alert" style={{ background: "#FEF2F2", border: "1px solid #FECACA", color: "#B91C1C", padding: "0.75rem 1rem", borderRadius: "8px", marginBottom: "1rem", fontWeight: 600 }}>{error}</div>}

      <div className="glass-card" style={{ padding: "2rem" }}>
        <form action={addTransaction} style={{ display: "flex", flexDirection: "column", gap: "1.5rem" }}>
          <div style={grid}>
            <label style={col}>
              <span style={label}>نوع المعاملة</span>
              <select name="type" required style={field}>
                <option value="income">إيراد</option>
                <option value="expense">مصروف</option>
              </select>
            </label>
            <label style={col}>
              <span style={label}>التصنيف</span>
              <select name="category" required style={field}>
                <optgroup label="إيرادات">
                  <option value="rent">إيجار</option>
                  <option value="dividend">أرباح استثمار</option>
                  <option value="donation">تبرع أو هبة</option>
                  <option value="other_income">إيراد آخر</option>
                </optgroup>
                <optgroup label="مصروفات">
                  <option value="maintenance">صيانة</option>
                  <option value="operations">تشغيل وإدارة</option>
                  <option value="fees">رسوم وأتعاب مهنية</option>
                  <option value="nazir_fee">أجرة الناظر</option>
                  <option value="other_expense">مصروف آخر</option>
                </optgroup>
              </select>
            </label>
          </div>

          <fieldset style={{ border: 0, padding: 0, margin: 0, display: "flex", flexDirection: "column", gap: "0.5rem" }}>
            <legend style={{ ...label, marginBottom: "0.5rem" }}>للإيرادات: هل هو ريع أم أصل؟</legend>
            <label style={{ display: "flex", gap: "0.5rem", alignItems: "center" }}><input type="radio" name="is_yield" value="true" defaultChecked /> ريع (غلة الوقف، يوزَّع على المستفيدين)</label>
            <label style={{ display: "flex", gap: "0.5rem", alignItems: "center" }}><input type="radio" name="is_yield" value="false" /> أصل (وقف جديد، ثمن بيع أو استبدال، لا يوزَّع)</label>
          </fieldset>

          <div style={grid}>
            <label style={col}>
              <span style={label}>المبلغ (ر.س)</span>
              <input type="number" name="amount" required min="1" step="0.01" style={field} />
            </label>
            <label style={col}>
              <span style={label}>تاريخ المعاملة</span>
              <input type="date" name="transaction_date" required defaultValue={today} max={today} style={field} />
            </label>
            <label style={col}>
              <span style={label}>رقم المرجع <small style={{ color: "var(--text-muted)", fontWeight: 500 }}>(فاتورة، سند، حوالة)</small></span>
              <input type="text" name="reference_no" maxLength={60} dir="ltr" style={field} />
            </label>
            <label style={col}>
              <span style={label}>الحساب البنكي</span>
              <select name="bank_account_id" style={field} defaultValue={accounts?.[0]?.id || ""}>
                <option value="">— غير محدد —</option>
                {accounts?.map((a) => <option key={a.id} value={a.id}>{a.bank_name} · {a.iban.slice(-4)}</option>)}
              </select>
            </label>
          </div>
          {!accounts?.length && (
            <p style={{ color: "#B45309", fontSize: "0.88rem", margin: 0 }}>
              لا يوجد حساب بنكي مسجّل للوقف. <Link href="/dashboard/settings" style={{ color: "inherit", fontWeight: 700 }}>أضفه من ملف الوقف</Link> لتُربط المعاملات به.
            </p>
          )}

          <label style={col}>
            <span style={label}>بند الميزانية <small style={{ color: "var(--text-muted)", fontWeight: 500 }}>(للمصروفات)</small></span>
            <select name="budget_id" style={field}>
              <option value="">— بدون ميزانية —</option>
              {budgets?.map((b) => <option key={b.id} value={b.id}>{b.name}{b.period ? ` · ${b.period}` : ""}</option>)}
            </select>
          </label>

          {(tasks || []).length > 0 && (
            <label style={col}>
              <span style={label}>مهمة الصيانة <small style={{ color: "var(--text-muted)", fontWeight: 500 }}>(لمصروفات الصيانة)</small></span>
              <select name="task_id" style={field}>
                <option value="">— بدون —</option>
                {tasks?.map((t) => <option key={t.id} value={t.id}>{t.title}</option>)}
              </select>
            </label>
          )}

          {(investments || []).length > 0 && (
            <label style={col}>
              <span style={label}>الاستثمار المرتبط <small style={{ color: "var(--text-muted)", fontWeight: 500 }}>(للإيرادات من استثمار)</small></span>
              <select name="investment_id" style={field}>
                <option value="">— بدون —</option>
                {investments?.map((i) => <option key={i.id} value={i.id}>{i.name}</option>)}
              </select>
            </label>
          )}

          <label style={col}>
            <span style={label}>الأصل المرتبط <small style={{ color: "var(--text-muted)", fontWeight: 500 }}>(اختياري)</small></span>
            <select name="asset_id" style={field}>
              <option value="">— عام (بدون أصل محدد) —</option>
              {assets?.map(a => <option key={a.id} value={a.id}>{a.name}</option>)}
            </select>
          </label>

          <label style={col}>
            <span style={label}>وصف المعاملة</span>
            <input type="text" name="description" required placeholder="مثال: إيجار محلات شهر مايو" style={field} />
          </label>

          <div style={{ display: "flex", justifyContent: "flex-end", gap: "1rem", marginTop: "0.5rem" }}>
            <Link href="/dashboard/finance" className="btn-outline" style={{ textDecoration: "none" }}>إلغاء</Link>
            <SubmitButton pendingText="جارٍ التسجيل…" className="btn-primary">تسجيل المعاملة</SubmitButton>
          </div>
        </form>
      </div>
    </div>
  );
}
