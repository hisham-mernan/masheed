// Per-record checks against the GAW rules: does this asset or beneficiary carry the data
// a rule needs, and do its dates hold up? A data check, not a compliance verdict.

export type Check = { rule: string; title: string; state: "ok" | "warn" | "missing"; note: string };

const YEAR = 365 * 86_400_000;
const age = (iso: string, now: number) => now - new Date(iso + "T00:00:00Z").getTime();

type AssetRow = { deed_number?: string | null; gaw_asset_ref?: string | null; valuation_date?: string | null; encumbrance?: string; encumbrance_court_ref?: string | null };
export function assetChecks(a: AssetRow, now: number): Check[] {
  return [
    a.deed_number && a.gaw_asset_ref
      ? { rule: "R03", title: "صك الملكية والتسجيل لدى الهيئة", state: "ok", note: "رقم الصك ورقم التسجيل مسجلان." }
      : { rule: "R03", title: "صك الملكية والتسجيل لدى الهيئة", state: "missing", note: a.deed_number ? "أدخل رقم التسجيل لدى الهيئة." : "أدخل رقم صك الملكية." },
    !a.valuation_date
      ? { rule: "G05", title: "تقييم خلال آخر 12 شهراً", state: "missing", note: "أدخل تاريخ آخر تقييم." }
      : age(a.valuation_date, now) > YEAR
        ? { rule: "G05", title: "تقييم خلال آخر 12 شهراً", state: "warn", note: "مضى على آخر تقييم أكثر من سنة." }
        : { rule: "G05", title: "تقييم خلال آخر 12 شهراً", state: "ok", note: "التقييم حديث." },
    a.encumbrance && a.encumbrance !== "none"
      ? a.encumbrance_court_ref
        ? { rule: "R26", title: "إذن المحكمة للرهن أو الاستبدال", state: "ok", note: "رقم الإذن مسجل." }
        : { rule: "R26", title: "إذن المحكمة للرهن أو الاستبدال", state: "missing", note: "الأصل مرهون أو مستبدل دون رقم إذن." }
      : { rule: "R26", title: "إذن المحكمة للرهن أو الاستبدال", state: "ok", note: "لا رهن ولا استبدال." },
  ];
}

type BenRow = { national_id?: string | null; nationality?: string | null; birth_date?: string | null; address?: string | null; id_expiry?: string | null; verified_at?: string | null; iban?: string | null };
export function beneficiaryChecks(b: BenRow, now: number): Check[] {
  const missing = [
    !b.national_id && "رقم الهوية", !b.nationality && "الجنسية", !b.birth_date && "تاريخ الميلاد", !b.address && "العنوان",
  ].filter(Boolean) as string[];
  return [
    missing.length
      ? { rule: "R10", title: "بيانات المستفيد الحقيقي", state: "missing", note: `ينقص: ${missing.join("، ")}.` }
      : b.id_expiry && age(b.id_expiry, now) > 0
        ? { rule: "R10", title: "بيانات المستفيد الحقيقي", state: "warn", note: "الهوية منتهية." }
        : { rule: "R10", title: "بيانات المستفيد الحقيقي", state: "ok", note: "الحقول الأساسية مكتملة." },
    !b.verified_at
      ? { rule: "R11", title: "التحقق من البيانات خلال 12 شهراً", state: "missing", note: "لم يُسجّل تاريخ تحقق." }
      : age(b.verified_at, now) > YEAR
        ? { rule: "R11", title: "التحقق من البيانات خلال 12 شهراً", state: "warn", note: "مضى على آخر تحقق أكثر من سنة." }
        : { rule: "R11", title: "التحقق من البيانات خلال 12 شهراً", state: "ok", note: "التحقق حديث." },
    b.iban
      ? { rule: "R07", title: "حساب لصرف الاستحقاق", state: "ok", note: "الآيبان مسجل." }
      : { rule: "R07", title: "حساب لصرف الاستحقاق", state: "missing", note: "أدخل آيبان المستفيد ليُصرف له." },
  ];
}

const TONE = {
  ok: { label: "مكتمل", color: "#067647", bg: "#ECFDF3" },
  warn: { label: "يحتاج متابعة", color: "#B54708", bg: "#FFFAEB" },
  missing: { label: "بيانات ناقصة", color: "#5B6170", bg: "#F2F3F5" },
};

export function RecordChecks({ checks }: { checks: Check[] }) {
  return (
    <div className="glass-card" style={{ padding: "1.25rem 1.5rem", marginBottom: "1.5rem" }}>
      <h3 style={{ marginTop: 0, marginBottom: "0.25rem" }}>اكتمال البيانات وفق قواعد الهيئة</h3>
      <p style={{ margin: "0 0 0.75rem", fontSize: "0.82rem", color: "var(--text-muted)" }}>فحص للبيانات المدخلة وتواريخها، وليس حكماً نهائياً بالامتثال.</p>
      <div style={{ display: "flex", flexDirection: "column" }}>
        {checks.map((c) => (
          <div key={c.rule} style={{ display: "grid", gridTemplateColumns: "48px minmax(0, 1fr) auto", gap: "0.75rem", alignItems: "center", padding: "0.6rem 0", borderTop: "1px solid var(--color-row-line, #EFF0F3)" }}>
            <code style={{ fontSize: "0.78rem", color: "var(--text-muted)" }}>{c.rule}</code>
            <div style={{ minWidth: 0 }}>
              <div style={{ fontWeight: 600, fontSize: "0.9rem" }}>{c.title}</div>
              <div style={{ fontSize: "0.8rem", color: "var(--text-muted)" }}>{c.note}</div>
            </div>
            <span style={{ background: TONE[c.state].bg, color: TONE[c.state].color, padding: "0.2rem 0.6rem", borderRadius: "6px", fontSize: "0.75rem", fontWeight: 700, whiteSpace: "nowrap" }}>{TONE[c.state].label}</span>
          </div>
        ))}
      </div>
    </div>
  );
}
