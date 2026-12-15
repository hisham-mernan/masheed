import Link from "next/link";
import { createClient, getUser } from "@/lib/supabase/server";
import { getWaqfScope } from "@/lib/waqf-scope";
import { nowMs } from "@/lib/account";
import WaqfProfileForm, { type WaqfProfile } from "@/components/dashboard/WaqfProfileForm";
import { assetsTotal, computedTier, effectiveTier } from "@/lib/compliance/tier";
import { loadHolidays, workingDaysLeft } from "@/lib/deadlines";
import AdminForm from "@/components/platform/AdminForm";
import StatusButtons from "@/components/dashboard/StatusButtons";
import { PageHead, Pill, s } from "@/components/platform/ui";
import { addBankAccount, addNazir, addRelatedParty, closeBankAccount, endNazir, removeRelatedParty } from "@/lib/waqf-profile-actions";

const ROLE_AR: Record<string, string> = { admin: "مدير الوقف", supervisor: "مشرف", auditor: "مراقب مالي", viewer: "قارئ فقط" };
const TYPE_AR: Record<string, string> = { khairi: "خيري", ahli: "أهلي (ذري)", mushtarak: "مشترك" };
const TIER_AR: Record<string, string> = { large: "كبير", medium: "متوسط", small: "صغير", direct_use: "انتفاع مباشر" };
const PURPOSE_AR: Record<string, string> = { main: "الحساب الرئيسي", fundraising: "حساب جمع التبرعات", other: "آخر" };
const CHECK: Record<string, [string, string]> = { ok: ["مكتمل", "pOk"], warn: ["يحتاج متابعة", "pWait"], bad: ["مخالفة محتملة", "pBad"], missing: ["بيانات ناقصة", "pOff"] };
const ACTIVE: Record<string, [string, string]> = { active: ["قائم", "pOk"], ended: ["منتهية", "pOff"], closed: ["مغلق", "pOff"] };

const day = (iso: string) => new Date(iso + "T00:00:00Z");
// Degree of kinship (migration 37): 1 parents/children, 2 siblings/grandparents/grandchildren, 3 uncles/aunts/nephews/nieces, 4 cousins
const DEGREE_AR: Record<number, string> = { 1: "الأولى (الوالدان، الأبناء)", 2: "الثانية (الإخوة، الأجداد، الأحفاد)", 3: "الثالثة (الأعمام والأخوال، أبناء الإخوة)", 4: "الرابعة (أبناء العم والخال)", 0: "شركة أو جهة مرتبطة" };
const fmtDate = (iso: string | null) => iso ? day(iso).toLocaleDateString("ar-SA-u-nu-latn", { dateStyle: "medium", timeZone: "UTC" }) : "—";

export default async function SettingsPage() {
  const supabase = await createClient();
  const { data: { user } } = await getUser(supabase);
  const { data: profile } = await supabase.from("profiles").select("full_name, role, waqf_id, is_platform_admin").eq("id", user?.id).single();
  const scope = profile?.is_platform_admin ? await getWaqfScope() : null;
  const waqfId = scope && scope !== "all" ? scope : profile?.waqf_id;
  const canEdit = profile?.role === "admin" || !!profile?.is_platform_admin;

  const hol = await loadHolidays(supabase);
  const [{ data: waqf }, { data: nazirs }, { data: accounts }, { data: related }, { data: assetValues }, { data: boardMembers }] = waqfId
    ? await Promise.all([
        supabase.from("waqfs").select("name, total_shares, type, size_tier, registration_number, gaw_registered_at, gaw_certificate_expires, deed_number, deed_date, deed_court, purposes, description").eq("id", waqfId).single(),
        supabase.from("waqf_nazirs").select("*").eq("waqf_id", waqfId).order("status").order("created_at"),
        supabase.from("waqf_bank_accounts").select("*").eq("waqf_id", waqfId).order("status").order("created_at"),
        supabase.from("waqf_related_parties").select("id, full_name, id_number, relation, degree, waqf_nazirs(full_name), board_members(full_name)").eq("waqf_id", waqfId).eq("status", "active").order("created_at"),
        supabase.from("assets").select("valuation, status").eq("waqf_id", waqfId),
        supabase.from("board_members").select("id, full_name, body").eq("waqf_id", waqfId).eq("status", "active").order("created_at"),
      ])
    : [{ data: null }, { data: null }, { data: null }, { data: null }, { data: null }, { data: null }];
  // The size tier is computed from asset values; the rules use the higher of that and the waqf's own pick
  const assetSum = assetsTotal(assetValues || []);
  const tierComputed = computedTier(assetSum);
  const tierUsed = waqf ? effectiveTier(waqf.size_tier, tierComputed) : null;
  const tierNote = (
    <p className={s.hint} style={{ margin: "0.5rem 0 1rem" }}>
      الفئة المطبقة في الامتثال: <b>{TIER_AR[tierUsed || ""] || "غير محددة (تُطبق قواعد الأوقاف الكبيرة والمتوسطة)"}</b>.{" "}
      {tierComputed
        ? <>محسوبة من قيمة الأصول المسجلة ({Math.round(assetSum).toLocaleString("en-US")} ر.س): {TIER_AR[tierComputed]}. يمكن اختيار «انتفاع مباشر» أو فئة أعلى فقط.</>
        : <>لا توجد قيم أصول مسجلة لحسابها، فتُطبق الفئة المختارة.</>}
    </p>
  );

  // Which profile-based GAW rules have the data they need (not a compliance verdict)
  const today = new Date(nowMs() + 3 * 3600_000).toISOString().slice(0, 10);
  const activeNazirs = (nazirs || []).filter((n) => n.status === "active");
  const checks: { rule: string; title: string; state: string; note: string }[] = waqf ? [
    (() => {
      if (!waqf.deed_date || !waqf.gaw_registered_at) return { rule: "R01", title: "التسجيل خلال 30 يوم عمل من الصك", state: "missing", note: "أدخل تاريخ الصك وتاريخ التسجيل." };
      const days = workingDaysLeft(waqf.deed_date, waqf.gaw_registered_at, hol);
      return { rule: "R01", title: "التسجيل خلال 30 يوم عمل من الصك", state: days <= 30 ? "ok" : "bad", note: `سُجّل بعد ${days} يوم عمل من تاريخ الصك.` };
    })(),
    (() => {
      if (!waqf.gaw_certificate_expires) return { rule: "R02", title: "شهادة التسجيل سارية", state: "missing", note: "أدخل تاريخ انتهاء الشهادة." };
      const left = Math.round((day(waqf.gaw_certificate_expires).getTime() - day(today).getTime()) / 86_400_000);
      return { rule: "R02", title: "شهادة التسجيل سارية", state: left < 0 ? "bad" : left <= 60 ? "warn" : "ok", note: left < 0 ? `انتهت منذ ${-left} يوماً.` : `تنتهي بعد ${left} يوماً.` };
    })(),
    { rule: "R04", title: "حساب بنكي باسم الوقف", ...((accounts || []).some((a) => a.status === "active") ? { state: "ok", note: "يوجد حساب قائم." } : { state: "missing", note: "أضف حساب الوقف البنكي." }) },
    activeNazirs.length === 0
      ? { rule: "R14", title: "الناظر مستوفٍ للشروط ومقيم في المملكة", state: "missing", note: "أضف الناظر." }
      : activeNazirs.some((n) => !n.saudi_resident)
        ? { rule: "R14", title: "الناظر مستوفٍ للشروط ومقيم في المملكة", state: "bad", note: "ناظر غير مقيم في المملكة." }
        : { rule: "R14", title: "الناظر مستوفٍ للشروط ومقيم في المملكة", ...(activeNazirs.every((n) => n.national_id) ? { state: "ok", note: "الهوية والإقامة مسجلتان." } : { state: "missing", note: "أكمل رقم الهوية لكل ناظر." }) },
    { rule: "R15", title: "صك النظارة موثق لدى المحكمة", ...(activeNazirs.length && activeNazirs.every((n) => n.appointment_ref && n.appointment_court) ? { state: "ok", note: "رقم الصك والمحكمة مسجلان." } : { state: "missing", note: "أدخل رقم صك النظارة والمحكمة لكل ناظر." }) },
  ] : [];

  return (
    <div className="fade-in" style={{ display: "flex", flexDirection: "column", gap: "1.5rem" }}>
      <PageHead title="ملف الوقف والإعدادات" lead="بيانات الوقف التي تُبنى عليها قواعد الهيئة العامة للأوقاف: التسجيل، الصك، النظّار، والحسابات البنكية." />

      {!waqf ? (
        <div className={`${s.alert} ${s.alertInfo}`}>
          {scope === "all" ? "اختر وقفاً محدداً من مبدّل الأوقاف في القائمة الجانبية لعرض ملفه." : "لا يوجد وقف مرتبط بحسابك."}
        </div>
      ) : (
        <>
          <section className={s.panel}>
            <h2>اكتمال بيانات الملف</h2>
            <p>يفحص ما إذا كانت البيانات المطلوبة لهذه القواعد مُدخلة، وما تقوله التواريخ. ليس حكماً نهائياً بالامتثال.</p>
            <div className={s.tableWrap}>
              <table className={s.table}>
                <thead><tr><th>القاعدة</th><th>المتطلب</th><th>الحالة</th><th>التفاصيل</th></tr></thead>
                <tbody>
                  {checks.map((c) => (
                    <tr key={c.rule}><td className={s.num}>{c.rule}</td><td>{c.title}</td><td><Pill map={CHECK} value={c.state} /></td><td className={s.muted}>{c.note}</td></tr>
                  ))}
                </tbody>
              </table>
            </div>
          </section>

          <section className={s.panel}>
            <h2>بيانات الوقف</h2>
            <p>{canEdit ? "يعدّلها مدير الوقف. كل تعديل يُسجَّل في سجل الأحداث." : "التعديل متاح لمدير الوقف فقط."}</p>
            {tierNote}
            {canEdit ? <WaqfProfileForm waqf={waqf as WaqfProfile} /> : (
              <div className={s.summary}>
                <div><span>الاسم</span><b>{waqf.name}</b></div>
                <div><span>النوع</span><b>{TYPE_AR[waqf.type || ""] || "—"}</b></div>
                <div><span>فئة الحجم المختارة</span><b>{TIER_AR[waqf.size_tier || ""] || "غير محددة"}</b></div>
                <div><span>رقم التسجيل</span><b className={s.num}>{waqf.registration_number || "—"}</b></div>
                <div><span>تاريخ التسجيل</span><b>{fmtDate(waqf.gaw_registered_at)}</b></div>
                <div><span>انتهاء الشهادة</span><b>{fmtDate(waqf.gaw_certificate_expires)}</b></div>
                <div><span>رقم الصك وتاريخه</span><b>{waqf.deed_number || "—"} · {fmtDate(waqf.deed_date)}</b></div>
                <div><span>إجمالي الأسهم</span><b className={s.num}>{Number(waqf.total_shares || 0).toLocaleString("en-US")}</b></div>
              </div>
            )}
          </section>

          <section className={s.panel}>
            <h2>النظّار</h2>
            <p>الناظر أو أعضاء مجلس النظارة، وصك تعيينهم وصلاحياتهم وأجرهم. لا يُحذف السجل؛ تُنهى النظارة بتاريخها.</p>
            <div className={s.tableWrap}>
              <table className={s.table}>
                <thead><tr><th>الناظر</th><th>الهوية والإقامة</th><th>صك النظارة</th><th>المدة</th><th>الحالة</th>{canEdit && <th></th>}</tr></thead>
                <tbody>
                  {nazirs?.length ? nazirs.map((n) => (
                    <tr key={n.id}>
                      <td><b>{n.full_name}</b><div className={s.muted}>{n.kind === "entity" ? "جهة اعتبارية" : "فرد"}{n.nationality ? ` · ${n.nationality}` : ""}</div></td>
                      <td><span className={s.num}>{n.national_id || "—"}</span><div className={s.muted}>{n.saudi_resident ? "مقيم في المملكة" : "غير مقيم"}</div></td>
                      <td><span className={s.num}>{n.appointment_ref || "—"}</span><div className={s.muted}>{n.appointment_court || ""}</div></td>
                      <td className={s.muted}>{fmtDate(n.appointed_at)} – {n.term_ends ? fmtDate(n.term_ends) : "مفتوحة"}</td>
                      <td><Pill map={ACTIVE} value={n.status} /></td>
                      {canEdit && <td>{n.status === "active" && <StatusButtons id={n.id} action={endNazir} options={[{ value: "ended", label: "إنهاء النظارة", danger: true }]} />}</td>}
                    </tr>
                  )) : <tr><td colSpan={canEdit ? 6 : 5} className={s.empty}>لم يُسجّل ناظر بعد.</td></tr>}
                </tbody>
              </table>
            </div>
            {canEdit && (
              <details style={{ marginTop: "1rem" }}>
                <summary className={s.label} style={{ cursor: "pointer" }}>إضافة ناظر</summary>
                <div style={{ marginTop: "1rem", maxWidth: 640 }}>
                  <AdminForm action={addNazir} submit="إضافة الناظر" fields={[
                    { name: "full_name", label: "الاسم الكامل أو اسم الجهة" },
                    { name: "kind", label: "النوع", type: "select", options: [["individual", "فرد"], ["entity", "جهة اعتبارية"]] },
                    { name: "national_id", label: "رقم الهوية أو السجل التجاري", optional: true, placeholder: "10 أرقام" },
                    { name: "nationality", label: "الجنسية", optional: true },
                    { name: "saudi_resident", label: "مقيم في المملكة", type: "select", options: [["yes", "نعم"], ["no", "لا"]] },
                    { name: "appointment_court", label: "المحكمة التي أصدرت صك النظارة", optional: true },
                    { name: "appointment_ref", label: "رقم صك النظارة", optional: true },
                    { name: "appointed_at", label: "تاريخ التعيين", type: "date", optional: true },
                    { name: "term_ends", label: "نهاية مدة النظارة", type: "date", optional: true },
                    { name: "powers", label: "الصلاحيات", type: "textarea", optional: true },
                    { name: "fee_basis", label: "أجرة الناظر وأساسها", optional: true },
                  ]} />
                </div>
              </details>
            )}
          </section>

          <section className={s.panel}>
            <h2>الأطراف ذات العلاقة</h2>
            <p>أقارب النظّار وأعضاء المجالس حتى الدرجة الرابعة والشركات المرتبطة بهم. يُقارن كل عقد بهذه القائمة: أقارب الناظر حتى الدرجة الثانية وشركاته طرف ذو علاقة يُحظر التعاقد معه ويُفصح عنه للهيئة، والدرجتان الثالثة والرابعة وأعضاء المجالس وأقاربهم تعارض مصالح يُفصح عنه ويُسجَّل.</p>
            <div className={s.tableWrap}>
              <table className={s.table}>
                <thead><tr><th>الاسم</th><th>رقم الهوية أو السجل</th><th>الصلة</th><th>الدرجة</th>{canEdit && <th></th>}</tr></thead>
                <tbody>
                  {related?.length ? related.map((r) => (
                    <tr key={r.id}>
                      <td><b>{r.full_name}</b></td>
                      <td className={s.num}>{r.id_number || "—"}</td>
                      <td>{r.relation}{(r.waqf_nazirs as unknown as { full_name: string } | null)?.full_name ? <div className={s.muted}>للناظر {(r.waqf_nazirs as unknown as { full_name: string }).full_name}</div> : null}{(r.board_members as unknown as { full_name: string } | null)?.full_name ? <div className={s.muted}>للعضو {(r.board_members as unknown as { full_name: string }).full_name}</div> : null}</td>
                      <td>{r.degree === null ? "—" : DEGREE_AR[r.degree]}</td>
                      {canEdit && <td><StatusButtons id={r.id} action={removeRelatedParty} options={[{ value: "removed", label: "إزالة", danger: true }]} /></td>}
                    </tr>
                  )) : <tr><td colSpan={canEdit ? 5 : 4} className={s.empty}>لم يُسجّل طرف ذو علاقة بعد.</td></tr>}
                </tbody>
              </table>
            </div>
            {canEdit && (
              <details style={{ marginTop: "1rem" }}>
                <summary className={s.label} style={{ cursor: "pointer" }}>إضافة طرف ذي علاقة</summary>
                <div style={{ marginTop: "1rem", maxWidth: 640 }}>
                  <AdminForm action={addRelatedParty} submit="إضافة الطرف" fields={[
                    { name: "full_name", label: "الاسم الكامل أو اسم الشركة" },
                    { name: "id_number", label: "رقم الهوية أو السجل التجاري", optional: true, placeholder: "10 أرقام" },
                    { name: "relation", label: "الصلة", placeholder: "مثال: ابن عم الناظر، شركة يملكها الناظر" },
                    { name: "degree", label: "درجة القرابة", type: "select", options: [["1", DEGREE_AR[1]], ["2", DEGREE_AR[2]], ["3", DEGREE_AR[3]], ["4", DEGREE_AR[4]], ["0", DEGREE_AR[0]]] },
                    { name: "person", label: "قريب أو شركة لـ", type: "select", options: [
                      ...activeNazirs.map((n) => [`n:${n.id}`, `الناظر: ${n.full_name}`] as [string, string]),
                      ...(boardMembers || []).map((b) => [`b:${b.id}`, `${b.body}: ${b.full_name}`] as [string, string]),
                    ] },
                  ]} />
                </div>
              </details>
            )}
          </section>

          <section className={s.panel}>
            <h2>الحسابات البنكية</h2>
            <p>حسابات باسم الوقف تمر عبرها كل إيراداته ومصروفاته. لا يُحذف الحساب؛ يُغلق بتاريخه.</p>
            <div className={s.tableWrap}>
              <table className={s.table}>
                <thead><tr><th>البنك</th><th>الآيبان</th><th>الغرض</th><th>الحالة</th>{canEdit && <th></th>}</tr></thead>
                <tbody>
                  {accounts?.length ? accounts.map((a) => (
                    <tr key={a.id}>
                      <td><b>{a.bank_name}</b><div className={s.muted}>{a.account_name}</div></td>
                      <td className={s.num} dir="ltr" style={{ textAlign: "right" }}>{a.iban}</td>
                      <td>{PURPOSE_AR[a.purpose] || a.purpose}</td>
                      <td><Pill map={ACTIVE} value={a.status} /></td>
                      {canEdit && <td>{a.status === "active" && <StatusButtons id={a.id} action={closeBankAccount} options={[{ value: "closed", label: "إغلاق الحساب", danger: true }]} />}</td>}
                    </tr>
                  )) : <tr><td colSpan={canEdit ? 5 : 4} className={s.empty}>لم يُسجّل حساب بنكي بعد.</td></tr>}
                </tbody>
              </table>
            </div>
            {canEdit && (
              <details style={{ marginTop: "1rem" }}>
                <summary className={s.label} style={{ cursor: "pointer" }}>إضافة حساب بنكي</summary>
                <div style={{ marginTop: "1rem", maxWidth: 640 }}>
                  <AdminForm action={addBankAccount} submit="إضافة الحساب" fields={[
                    { name: "bank_name", label: "البنك" },
                    { name: "account_name", label: "اسم صاحب الحساب كما في البنك" },
                    { name: "iban", label: "الآيبان", placeholder: "SA0000000000000000000000" },
                    { name: "purpose", label: "الغرض", type: "select", options: [["main", "الحساب الرئيسي"], ["fundraising", "حساب جمع التبرعات"], ["other", "آخر"]] },
                    { name: "opened_at", label: "تاريخ الفتح", type: "date", optional: true },
                  ]} />
                </div>
              </details>
            )}
          </section>
        </>
      )}

      <section className={s.panel}>
        <h2>حسابك</h2>
        <div className={s.summary}>
          <div><span>الاسم</span><b>{profile?.full_name || "—"}</b></div>
          <div><span>البريد</span><b dir="ltr">{user?.email}</b></div>
          <div><span>الدور</span><b>{ROLE_AR[profile?.role || ""] || profile?.role}{profile?.is_platform_admin ? " · مدير منصة" : ""}</b></div>
        </div>
        <div style={{ display: "flex", gap: "0.5rem", marginTop: "1rem", flexWrap: "wrap" }}>
          <Link href="/dashboard/profile" className={`${s.btn} ${s.btnGhost} ${s.btnSm}`}>الملف الشخصي وكلمة المرور</Link>
          <Link href="/dashboard/compliance" className={`${s.btn} ${s.btnGhost} ${s.btnSm}`}>إدارة المستخدمين</Link>
        </div>
      </section>
    </div>
  );
}
