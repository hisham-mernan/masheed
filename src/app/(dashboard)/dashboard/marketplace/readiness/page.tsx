import Link from "next/link";
import { createClient, getUser } from "@/lib/supabase/server";
import { getWaqfScope } from "@/lib/waqf-scope";
import { nowMs } from "@/lib/account";
import { loadCompliance } from "@/lib/compliance/load";
import { PageHead, Pill, s } from "@/components/platform/ui";

export const metadata = { title: "جاهزية الإدراج | مَشيد" };

// What a waqf must show before offering an opportunity to the public, drawn from the
// Masheed Waqf Rulebook. Every item reads the compliance score's own result for that rule.
const ITEMS: { codes: string[]; title: string; why: string; fix: string }[] = [
  { codes: ["R01", "R02"], title: "الوقف مسجل لدى الهيئة وشهادته سارية وتحديثاته مرفوعة", why: "لا يُطرح وقف غير مسجل أو بشهادة منتهية.", fix: "/dashboard/settings" },
  { codes: ["R03"], title: "كل أصل له صك ومسجل لدى الهيئة", why: "المستثمر يرى أصلاً موثق الملكية.", fix: "/dashboard/assets" },
  { codes: ["R04", "R05"], title: "حسابات بنكية باسم الوقف، وكل الأموال تمر بها", why: "أي مال يُجمع لاحقاً يدخل حساب الوقف لا غيره.", fix: "/dashboard/settings" },
  { codes: ["R06", "R09"], title: "مصارف الصك وشروط الواقف مسجلة ومطبقة", why: "الفرصة يجب ألا تخالف شرط الواقف.", fix: "/dashboard/deed" },
  { codes: ["R19", "R20", "R21"], title: "قوائم مالية مدققة أو معتمدة ومرفوعة للهيئة", why: "أساس أي إفصاح مالي للمهتمين.", fix: "/dashboard/compliance/rules" },
  { codes: ["R23"], title: "لا تعاقد غير مفصح عنه مع الناظر أو أقاربه", why: "تعارض المصالح يمنع الطرح.", fix: "/dashboard/contracts" },
  { codes: ["R27"], title: "ترخيص جمع التبرعات من الهيئة", why: "لا تُعتمد فرصة على المنصة دونه.", fix: "/dashboard/compliance/rules?rule=R27#evidence" },
  { codes: ["R29"], title: "لا طلب من الهيئة متأخر عن موعده", why: "طلب متأخر يعني مخالفة قائمة.", fix: "/dashboard/deadlines" },
  { codes: ["G13", "G14"], title: "قرار مجلس النظارة بالطرح موثقاً، والقرارات تُتابع", why: "الطرح قرار جوهري يحتاج مبررات وتحليل أثر.", fix: "/dashboard/governance" },
];
const STATUS: Record<string, [string, string]> = { ok: ["مستوفى", "pOk"], part: ["جزئياً", "pWait"], no: ["غير مستوفى", "pBad"], na: ["لا ينطبق", "pOff"] };

export default async function ReadinessPage() {
  const supabase = await createClient();
  const { data: { user } } = await getUser(supabase);
  const { data: profile } = await supabase.from("profiles").select("waqf_id, is_platform_admin").eq("id", user?.id).single();
  const scope = profile?.is_platform_admin ? await getWaqfScope() : null;
  const waqfId = scope && scope !== "all" ? scope : profile?.waqf_id;

  if (!waqfId) {
    return (
      <div className="fade-in">
        <PageHead title="جاهزية الإدراج" />
        <div className={`${s.alert} ${s.alertInfo}`}>{scope === "all" ? "اختر وقفاً محدداً من المبدّل." : "لا يوجد وقف مرتبط بحسابك."}</div>
      </div>
    );
  }

  const [c, { data: licensed }] = await Promise.all([
    loadCompliance(supabase, waqfId, nowMs()),
    supabase.from("listing_requests").select("id").eq("waqf_id", waqfId).not("licence_ref", "is", null).gte("licence_expires", new Date().toISOString().slice(0, 10)).limit(1),
  ]);
  if (!c) return <div className={`${s.alert} ${s.alertErr}`}>تعذّر تحميل بيانات الوقف.</div>;

  const rows = ITEMS.map((it) => {
    const rs = it.codes.map((code) => c.results.find((r) => r.rule.code === code)).filter((r) => r && r.status !== "na");
    // A licence entered on a listing application counts for R27 too
    if (it.codes[0] === "R27" && licensed?.length) return { ...it, state: "ok", notes: ["ترخيص ساري مسجل على طلب إدراج."] };
    if (!rs.length) return { ...it, state: it.codes[0] === "R27" ? "no" : "na", notes: it.codes[0] === "R27" ? ["سجّل الترخيص دليلاً أو على طلب الإدراج."] : [] };
    const value = rs.reduce((sum, r) => sum + r!.value, 0) / rs.length;
    return { ...it, state: value >= 1 ? "ok" : value > 0 ? "part" : "no", notes: rs.map((r) => `${r!.rule.code}: ${r!.note}`) };
  });
  const counted = rows.filter((r) => r.state !== "na");
  const met = counted.filter((r) => r.state === "ok").length;
  const ready = met === counted.length && !c.capped;

  return (
    <div className="fade-in" style={{ display: "flex", flexDirection: "column", gap: "1.5rem" }}>
      <PageHead
        title="جاهزية الإدراج على منصة وقف مَشيد"
        lead="ما يلزم الوقف قبل عرض فرصة للعموم، من دليل قواعد الأوقاف. كل بند يقرأ نتيجة القاعدة نفسها في مؤشر الامتثال. الإدراج لعرض الفرصة وتسجيل الاهتمام فقط؛ لا يُقبل مال على المنصة."
        action={<Link href="/dashboard/marketplace" className={`${s.btn} ${s.btnGhost}`}>طلبات الإدراج</Link>}
      />

      <section className={s.panel}>
        <h2 style={{ display: "flex", gap: "0.75rem", alignItems: "center", flexWrap: "wrap" }}>
          {met} من {counted.length} متطلبات مستوفاة
          <span className={`${s.pill} ${ready ? s.pOk : s.pBad}`}>{ready ? "جاهز لطلب الإدراج" : "غير جاهز بعد"}</span>
        </h2>
        {c.capped && <div className={`${s.alert} ${s.alertWarn}`}>توجد قاعدة حرجة غير مستوفاة في مؤشر الامتثال، فلا يُطلب الإدراج حتى تُستوفى.</div>}
        <div className={s.tableWrap}>
          <table className={s.table}>
            <thead><tr><th>المتطلب</th><th>القواعد</th><th>الحالة</th><th></th></tr></thead>
            <tbody>
              {rows.map((r) => (
                <tr key={r.title}>
                  <td><b>{r.title}</b><div className={s.muted}>{r.why}</div>{r.notes.map((n) => <div key={n} className={s.muted} style={{ fontSize: "0.8rem" }}>{n}</div>)}</td>
                  <td className={s.num}>{r.codes.join(" · ")}</td>
                  <td><Pill map={STATUS} value={r.state} /></td>
                  <td>{r.state !== "ok" && r.state !== "na" && <Link href={r.fix} style={{ color: "#8561AD", fontWeight: 700 }}>أكمل ←</Link>}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        {ready && <p style={{ marginTop: "1rem" }}><Link href="/dashboard/marketplace/apply" className={s.btn}>تقديم طلب الإدراج</Link></p>}
      </section>
    </div>
  );
}
