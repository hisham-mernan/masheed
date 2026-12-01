// Fields the GAW rules need on assets and beneficiaries, shared by the add and edit forms

const inputStyle: React.CSSProperties = { padding: "0.75rem", borderRadius: "6px", border: "1px solid var(--border-color)", background: "var(--bg-main)", color: "var(--text-main)", width: "100%" };
const grid: React.CSSProperties = { display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(220px, 1fr))", gap: "1rem" };
const legend: React.CSSProperties = { fontWeight: 700, color: "var(--color-primary-dark, #6B46A0)", fontSize: "0.95rem", padding: 0, marginBottom: "0.75rem" };

function Field({ label, hint, children }: { label: string; hint?: string; children: React.ReactNode }) {
  return (
    <label style={{ display: "flex", flexDirection: "column", gap: "0.4rem", fontWeight: 600, color: "var(--text-main)", minWidth: 0 }}>
      <span>{label}{hint && <small style={{ fontWeight: 500, color: "var(--text-muted)", marginInlineStart: 6 }}>{hint}</small>}</span>
      {children}
    </label>
  );
}

type Asset = { asset_class?: string; deed_number?: string | null; deed_date?: string | null; gaw_asset_ref?: string | null; valuation_date?: string | null; valuer?: string | null; encumbrance?: string; encumbrance_court_ref?: string | null };

export function AssetRegistryFields({ asset = {} }: { asset?: Asset }) {
  return (
    <fieldset style={{ border: 0, padding: 0, margin: 0, display: "flex", flexDirection: "column", gap: "1rem" }}>
      <legend style={legend}>الصك والتسجيل والتقييم</legend>
      <div style={grid}>
        <Field label="صفة الأصل" hint="أصل موقوف أم مال قابل للتصرف">
          <select name="asset_class" defaultValue={asset.asset_class || "endowed"} style={inputStyle}>
            <option value="endowed">أصل موقوف</option>
            <option value="disposable">مال قابل للتصرف (غلة أو تبرع)</option>
          </select>
        </Field>
        <Field label="رقم صك الملكية"><input name="deed_number" dir="ltr" defaultValue={asset.deed_number || ""} maxLength={60} style={inputStyle} /></Field>
        <Field label="تاريخ الصك"><input name="deed_date" type="date" defaultValue={asset.deed_date || ""} style={inputStyle} /></Field>
        <Field label="رقم التسجيل لدى الهيئة"><input name="gaw_asset_ref" dir="ltr" defaultValue={asset.gaw_asset_ref || ""} maxLength={60} style={inputStyle} /></Field>
        <Field label="تاريخ آخر تقييم" hint="يُقيَّم كل 12 شهراً"><input name="valuation_date" type="date" defaultValue={asset.valuation_date || ""} style={inputStyle} /></Field>
        <Field label="المقيّم المعتمد"><input name="valuer" defaultValue={asset.valuer || ""} maxLength={160} style={inputStyle} /></Field>
        <Field label="الرهن أو الاستبدال">
          <select name="encumbrance" defaultValue={asset.encumbrance || "none"} style={inputStyle}>
            <option value="none">لا يوجد</option>
            <option value="mortgaged">مرهون</option>
            <option value="substituted">مستبدل</option>
          </select>
        </Field>
        <Field label="رقم إذن المحكمة" hint="للرهن أو الاستبدال"><input name="encumbrance_court_ref" dir="ltr" defaultValue={asset.encumbrance_court_ref || ""} maxLength={60} style={inputStyle} /></Field>
      </div>
    </fieldset>
  );
}

type Beneficiary = { nationality?: string | null; birth_date?: string | null; id_expiry?: string | null; address?: string | null; iban?: string | null; beneficiary_class?: string | null; verified_at?: string | null };

export function BeneficiaryIdentityFields({ b = {}, classes = [] }: { b?: Beneficiary; classes?: string[] }) {
  const options = b.beneficiary_class && !classes.includes(b.beneficiary_class) ? [...classes, b.beneficiary_class] : classes;
  return (
    <fieldset style={{ border: 0, padding: 0, margin: 0, display: "flex", flexDirection: "column", gap: "1rem" }}>
      <legend style={legend}>بيانات المستفيد الحقيقي والتحقق</legend>
      <div style={grid}>
        <Field label="الجنسية"><input name="nationality" defaultValue={b.nationality || ""} maxLength={60} style={inputStyle} /></Field>
        <Field label="تاريخ الميلاد"><input name="birth_date" type="date" defaultValue={b.birth_date || ""} style={inputStyle} /></Field>
        <Field label="انتهاء الهوية"><input name="id_expiry" type="date" defaultValue={b.id_expiry || ""} style={inputStyle} /></Field>
        <Field label="فئة الاستحقاق" hint="مصرفه من الصك">
          {options.length ? (
            <select name="beneficiary_class" defaultValue={b.beneficiary_class || ""} style={inputStyle}>
              <option value="">— اختر المصرف —</option>
              {options.map((c) => <option key={c} value={c}>{c}</option>)}
            </select>
          ) : <input name="beneficiary_class" defaultValue={b.beneficiary_class || ""} maxLength={80} placeholder="سجّل مصارف الوقف في صفحة الصك أولاً" style={inputStyle} />}
        </Field>
        <Field label="آيبان المستفيد"><input name="iban" dir="ltr" defaultValue={b.iban || ""} placeholder="SA0000000000000000000000" style={inputStyle} /></Field>
        <Field label="تاريخ آخر تحقق من البيانات"><input name="verified_at" type="date" defaultValue={b.verified_at || ""} style={inputStyle} /></Field>
      </div>
      <Field label="العنوان الوطني"><input name="address" defaultValue={b.address || ""} maxLength={300} style={inputStyle} /></Field>
    </fieldset>
  );
}
