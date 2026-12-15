import Link from "next/link";
import { createClient, getUser } from "@/lib/supabase/server";
import { getWaqfScope } from "@/lib/waqf-scope";
import { nowMs } from "@/lib/account";
import { loadCompliance } from "@/lib/compliance/load";
import { PRINCIPLES, RULES, SEVERITY_AR, CRITICAL_CAP } from "@/lib/compliance/rules";
import type { Result, Status } from "@/lib/compliance/evaluate";
import { addEvidence, withdrawEvidence } from "@/lib/compliance/actions";
import AdminForm from "@/components/platform/AdminForm";
import StatusButtons from "@/components/dashboard/StatusButtons";
import { PageHead, s } from "@/components/platform/ui";
import ScoreHistory from "@/components/dashboard/ScoreHistory";
import { saveSnapshot } from "@/lib/compliance/snapshot";
import RulebookAssistant from "@/components/dashboard/RulebookAssistant";
import styles from "./rules.module.css";

export const metadata = { title: "مؤشر الامتثال | مَشيد" };

const STATUS: Record<Status, [string, string]> = {
  met: ["مستوفاة", styles.ok], partial: ["مستوفاة جزئياً", styles.warn], expired: ["منتهية", styles.bad],
  missing: ["ناقصة", styles.bad], failed: ["غير مستوفاة", styles.bad], na: ["لا تنطبق", styles.off],
};
const SEV_CLASS: Record<string, string> = { critical: styles.sevCrit, high: styles.sevHigh, medium: styles.sevMed, guidance: styles.sevGuide };
const KIND_AR: Record<string, string> = { document: "مستند", court_ref: "إذن محكمة", filing_ref: "مرجع إيداع", declaration: "إقرار" };
const pct = (v: number | null) => (v === null ? "—" : `${Math.round(v)}%`);
const fmtDate = (iso: string) => new Date(iso + "T00:00:00Z").toLocaleDateString("ar-SA-u-nu-latn", { dateStyle: "medium", timeZone: "UTC" });

function RuleRow({ r, canWrite, canWithdraw, canAsk }: { r: Result; canWrite: boolean; canWithdraw: boolean; canAsk: boolean }) {
  const [label, cls] = STATUS[r.status];
  return (
    <tr className={r.status === "na" ? styles.dim : undefined}>
      <td className={styles.code}>{r.rule.code}</td>
      <td>
        <b className={styles.ruleTitle}>{r.rule.title}</b>
        <div className={styles.muted}>{r.rule.source} · {r.rule.basis === "auto" ? "يُفحص من بيانات النظام" : "يُثبت بدليل"}</div>
        {r.evidence.length > 0 && (
          <ul className={styles.evidence}>
            {r.evidence.map((e) => (
              <li key={e.id}>
                <span>{KIND_AR[e.kind] || e.kind}: {e.title}{e.reference ? ` (${e.reference})` : ""} · {fmtDate(e.evidence_date)}{e.valid_until ? ` حتى ${fmtDate(e.valid_until)}` : ""}</span>
                {canWithdraw && <StatusButtons id={e.id} action={withdrawEvidence} options={[{ value: "withdrawn", label: "سحب", danger: true }]} />}
              </li>
            ))}
          </ul>
        )}
      </td>
      <td><span className={`${styles.sev} ${SEV_CLASS[r.rule.severity]}`}>{SEVERITY_AR[r.rule.severity]}</span></td>
      <td>
        <span className={`${styles.pill} ${cls}`}>{label}{r.status === "partial" ? ` ${Math.round(r.value * 100)}%` : ""}</span>
        <div className={styles.note}>{r.note}</div>
      </td>
      <td>
        {canWrite && r.status !== "na" && r.rule.basis === "evidence" && <Link href={`?rule=${r.rule.code}#evidence`} className={styles.link}>سجّل دليلاً</Link>}
        {canAsk && r.status !== "na" && <div><Link href={`?ask=${r.rule.code}#assistant`} className={styles.link}>اشرحها</Link></div>}
      </td>
    </tr>
  );
}

export default async function ComplianceRulesPage({ searchParams }: { searchParams: Promise<{ rule?: string; ask?: string }> }) {
  const { rule: preset, ask } = await searchParams;
  const supabase = await createClient();
  const { data: { user } } = await getUser(supabase);
  const { data: profile } = await supabase.from("profiles").select("role, waqf_id, is_platform_admin").eq("id", user?.id).single();
  const scope = profile?.is_platform_admin ? await getWaqfScope() : null;
  const waqfId = scope && scope !== "all" ? scope : profile?.waqf_id;
  const canWrite = !!profile?.is_platform_admin || ["admin", "supervisor"].includes(profile?.role || "");
  const canWithdraw = !!profile?.is_platform_admin || profile?.role === "admin";
  // The Rulebook assistant (migration 41): staff who read the Rulebook, once the Anthropic key is set
  const canAsk = (!!profile?.is_platform_admin || ["admin", "supervisor", "auditor"].includes(profile?.role || "")) && !!process.env.ANTHROPIC_API_KEY;

  if (!waqfId) {
    return (
      <div className="fade-in">
        <PageHead title="مؤشر الامتثال" />
        <div className={`${s.alert} ${s.alertInfo}`}>{scope === "all" ? "اختر وقفاً محدداً من المبدّل لعرض مؤشره." : "لا يوجد وقف مرتبط بحسابك."}</div>
      </div>
    );
  }

  const now = nowMs();
  const [c, { data: docs }] = await Promise.all([
    loadCompliance(supabase, waqfId, now),
    supabase.from("documents").select("id, title").eq("waqf_id", waqfId).eq("status", "active").order("created_at", { ascending: false }).limit(200),
  ]);
  if (!c) return <div className={`${s.alert} ${s.alertErr}`}>تعذّر تحميل بيانات الوقف.</div>;
  await saveSnapshot(waqfId, c, now);
  const { data: history } = await supabase.from("compliance_snapshots").select("taken_on, regulatory, maturity, capped")
    .eq("waqf_id", waqfId).gte("taken_on", new Date(now - 365 * 86_400_000).toISOString().slice(0, 10)).order("taken_on");

  const binding = c.results.filter((r) => r.rule.code.startsWith("R"));
  const guidance = c.results.filter((r) => r.rule.code.startsWith("G"));
  const rank = { critical: 0, high: 1, medium: 2, guidance: 3 } as const;
  const gaps = binding.filter((r) => r.status !== "na" && r.value < 1).sort((a, b) => rank[a.rule.severity] - rank[b.rule.severity]);
  const applicable = binding.filter((r) => r.status !== "na").length;
  const evidenceRules = RULES.filter((r) => r.basis === "evidence" && c.results.find((x) => x.rule.code === r.code)?.status !== "na");

  return (
    <div className={`fade-in ${styles.page}`}>
      <PageHead
        title="مؤشر الامتثال"
        lead="تقييم ذاتي لقواعد الهيئة العامة للأوقاف من بيانات الوقف والأدلة المسجلة. ليس تقييماً أو شهادة من الهيئة."
        action={<Link href="/dashboard/compliance" className={`${s.btn} ${s.btnGhost}`}>المستخدمون وسجل التغييرات</Link>}
      />

      {!c.tierKnown && (
        <div className={`${s.alert} ${s.alertWarn}`}>فئة حجم الوقف غير محددة، فطُبّقت قواعد الأوقاف الكبيرة والمتوسطة. <Link href="/dashboard/settings">حدّدها في ملف الوقف</Link>.</div>
      )}

      <section className={styles.scores}>
        <article className={`${styles.scoreCard} ${c.capped ? styles.capped : ""}`}>
          <span className={styles.scoreLabel}>الامتثال النظامي</span>
          <b className={styles.scoreValue}>{pct(c.regulatory)}</b>
          <div className={styles.meter}><i style={{ width: `${c.regulatory ?? 0}%` }} /></div>
          <p className={styles.scoreNote}>
            {applicable} قاعدة ملزمة تنطبق على الوقف، وزن الحرجة 10 والعالية 6 والمتوسطة 3.
            {c.capped && ` توجد قاعدة حرجة غير مستوفاة، فلا يتجاوز المؤشر ${CRITICAL_CAP}%.`}
          </p>
        </article>
        <article className={styles.scoreCard}>
          <span className={styles.scoreLabel}>نضج الحوكمة</span>
          <b className={styles.scoreValue}>{pct(c.maturity)}</b>
          <ul className={styles.principles}>
            {Object.entries(PRINCIPLES).map(([p, name]) => (
              <li key={p}>
                <span>{p} {name}</span>
                <span className={styles.meter}><i className={styles.olive} style={{ width: `${c.byPrinciple[p] ?? 0}%` }} /></span>
                <span className={styles.num}>{pct(c.byPrinciple[p])}</span>
              </li>
            ))}
          </ul>
        </article>
      </section>

      <section className={s.panel}>
        <h2>تطور المؤشرين خلال سنة</h2>
        <ScoreHistory points={(history || []).map((h) => ({ ...h, regulatory: h.regulatory === null ? null : Number(h.regulatory), maturity: h.maturity === null ? null : Number(h.maturity) }))} />
      </section>

      {gaps.length > 0 && (
        <section className={s.panel}>
          <h2>الفجوات المفتوحة</h2>
          <p>القواعد الملزمة غير المستوفاة، الأشد أولاً.</p>
          <ol className={styles.gaps}>
            {gaps.slice(0, 8).map((r) => (
              <li key={r.rule.code}>
                <span className={`${styles.sev} ${SEV_CLASS[r.rule.severity]}`}>{SEVERITY_AR[r.rule.severity]}</span>
                <span><b>{r.rule.code}</b> {r.rule.title}<span className={styles.note}>{r.note}</span></span>
              </li>
            ))}
          </ol>
        </section>
      )}

      {profile?.is_platform_admin && !process.env.ANTHROPIC_API_KEY && (
        <div className={`${s.alert} ${s.alertInfo}`}>مساعد القواعد يظهر هنا بعد ضبط ANTHROPIC_API_KEY في إعدادات Vercel وتشغيل الترحيل 41.</div>
      )}
      {canAsk && (
        <section className={s.panel} id="assistant">
          <h2>مساعد القواعد</h2>
          <p>يشرح القاعدة، ويرتب ما ينقص الوقف، ويصوغ مسودات الخطابات والإقرارات، من حالة الوقف الظاهرة في هذه الصفحة. حتى 30 طلباً في اليوم لكل مستخدم.</p>
          <RulebookAssistant key={ask || "none"} preset={ask} rules={c.results.filter((r) => r.status !== "na").map((r) => ({ code: r.rule.code, title: r.rule.title }))} />
        </section>
      )}

      <section className={s.panel}>
        <h2>القواعد الملزمة</h2>
        <p>من نظام الهيئة ولائحة النظارة وجدول المخالفات ومعايير المستفيد الحقيقي ولوائح المنتجات الاستثمارية وجمع التبرعات.</p>
        <div className={s.tableWrap}>
          <table className={`${s.table} ${styles.table}`}>
            <thead><tr><th>الرمز</th><th>القاعدة</th><th>الأهمية</th><th>الحالة</th><th></th></tr></thead>
            <tbody>{binding.map((r) => <RuleRow key={r.rule.code} r={r} canWrite={canWrite} canWithdraw={canWithdraw} canAsk={canAsk} />)}</tbody>
          </table>
        </div>
      </section>

      <section className={s.panel}>
        <h2>مبادئ الحوكمة</h2>
        <p>من مبادئ حوكمة الأوقاف. إرشادية غير ملزمة، ولا تدخل في مؤشر الامتثال النظامي.</p>
        <div className={s.tableWrap}>
          <table className={`${s.table} ${styles.table}`}>
            <thead><tr><th>الرمز</th><th>الممارسة</th><th>المبدأ</th><th>الحالة</th><th></th></tr></thead>
            <tbody>{guidance.map((r) => <RuleRow key={r.rule.code} r={{ ...r, rule: { ...r.rule, source: `${r.rule.principle} ${PRINCIPLES[r.rule.principle || ""] || ""} · ${r.rule.source}` } }} canWrite={canWrite} canWithdraw={canWithdraw} canAsk={canAsk} />)}</tbody>
          </table>
        </div>
      </section>

      {canWrite && (
        <section className={s.panel} id="evidence">
          <h2>تسجيل دليل</h2>
          <p>لكل قاعدة تُثبت بدليل: اختر القاعدة، وأرفق مستنداً من أرشيف المستندات إن وجد، وحدد تاريخه ومدة سريانه.</p>
          <div style={{ maxWidth: 680 }}>
            <AdminForm action={addEvidence} submit="تسجيل الدليل" fields={[
              { name: "rule_code", label: "القاعدة", type: "select", options: [
                ...evidenceRules.filter((r) => r.code === preset), ...evidenceRules.filter((r) => r.code !== preset),
              ].map((r) => [r.code, `${r.code} — ${r.title}`] as [string, string]) },
              { name: "kind", label: "نوع الدليل", type: "select", options: [["document", "مستند"], ["court_ref", "إذن محكمة"], ["filing_ref", "مرجع إيداع لدى الهيئة"], ["declaration", "إقرار من الناظر"]] },
              { name: "title", label: "وصف الدليل", placeholder: "مثال: تقرير المراجع الخارجي لعام 2025" },
              { name: "reference", label: "الرقم المرجعي", optional: true },
              { name: "evidence_date", label: "تاريخ الدليل", type: "date" },
              { name: "valid_until", label: "ساري حتى", type: "date", optional: true },
              { name: "document_id", label: "المستند من الأرشيف", type: "select", optional: true, options: [["", "— بدون مستند —"], ...(docs || []).map((d) => [d.id, d.title] as [string, string])] },
              { name: "notes", label: "ملاحظات", type: "textarea", optional: true },
            ]} />
          </div>
        </section>
      )}
    </div>
  );
}
