import Link from "next/link";
import { createClient, getUser } from "@/lib/supabase/server";
import { getWaqfScope } from "@/lib/waqf-scope";
import { nowMs } from "@/lib/account";
import { loadCompliance } from "@/lib/compliance/load";
import { addDeclaration, addMember, endMember, saveMeetingsPerYear } from "@/lib/governance-actions";
import AdminForm from "@/components/platform/AdminForm";
import StatusButtons from "@/components/dashboard/StatusButtons";
import { PageHead, Pill, s } from "@/components/platform/ui";

export const metadata = { title: "المجلس واللجان | مَشيد" };

const ROLE_AR: Record<string, string> = { chair: "رئيس", member: "عضو", secretary: "أمين سر" };
const RULE_STATUS: Record<string, [string, string]> = { met: ["مستوفاة", "pOk"], partial: ["جزئياً", "pWait"], missing: ["ناقصة", "pOff"], failed: ["غير مستوفاة", "pBad"], expired: ["منتهية", "pBad"], na: ["لا تنطبق", "pOff"] };

export default async function BoardPage() {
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
        <PageHead title="المجلس واللجان" />
        <div className={`${s.alert} ${s.alertInfo}`}>{scope === "all" ? "اختر وقفاً محدداً من المبدّل." : "لا يوجد وقف مرتبط بحسابك."}</div>
      </div>
    );
  }

  const now = nowMs();
  const year = new Date(now + 3 * 3600_000).getUTCFullYear();
  const [{ data: members, error }, { data: decls }, { data: waqf }, compliance] = await Promise.all([
    supabase.from("board_members").select("id, full_name, body, is_board, role, independent, appointed_on, ended_on, status").eq("waqf_id", waqfId).order("status").order("is_board", { ascending: false }).order("created_at"),
    supabase.from("conflict_declarations").select("member_id, year, has_conflict, details, declared_on").eq("waqf_id", waqfId).gte("year", year - 1),
    supabase.from("waqfs").select("board_meetings_per_year").eq("id", waqfId).single(),
    loadCompliance(supabase, waqfId, now),
  ]);
  const active = (members || []).filter((m) => m.status === "active");
  const ended = (members || []).filter((m) => m.status !== "active");
  const declOf = (id: string, y: number) => (decls || []).find((d) => d.member_id === id && d.year === y);
  const rules = ["G10", "G11", "G15", "G17"].map((code) => compliance?.results.find((r) => r.rule.code === code)).filter(Boolean);
  const perYear = waqf?.board_meetings_per_year ?? 4;

  return (
    <div className="fade-in" style={{ display: "flex", flexDirection: "column", gap: "1.5rem" }}>
      <PageHead
        title="المجلس واللجان"
        lead="أعضاء مجلس النظارة واللجان واستقلاليتهم، وعدد الاجتماعات السنوي المعتمد، وإقرارات تعارض المصالح السنوية. منها يُسجَّل الحضور والتصويت في كل اجتماع."
        action={<Link href="/dashboard/governance" className={`${s.btn} ${s.btnGhost}`}>سجل القرارات</Link>}
      />
      {error && <div className={`${s.alert} ${s.alertWarn}`}>جداول الحوكمة غير موجودة بعد في قاعدة البيانات (الترحيل 26).</div>}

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
        <h2>الأعضاء ({active.length})</h2>
        {active.length ? (
          <div className={s.tableWrap}>
            <table className={s.table}>
              <thead><tr><th>العضو</th><th>المجلس أو اللجنة</th><th>الصفة</th><th>مستقل</th><th>إقرار {year}</th>{isAdmin && <th></th>}</tr></thead>
              <tbody>
                {active.map((m) => {
                  const dcl = declOf(m.id, year);
                  return (
                    <tr key={m.id}>
                      <td><b>{m.full_name}</b>{m.appointed_on && <div className={s.muted}>منذ {m.appointed_on}</div>}</td>
                      <td>{m.body}{!m.is_board && <div className={s.muted}>لجنة</div>}</td>
                      <td>{ROLE_AR[m.role] || m.role}</td>
                      <td>{m.independent ? <span className={`${s.pill} ${s.pOk}`}>مستقل</span> : "—"}</td>
                      <td>{dcl ? <span className={`${s.pill} ${dcl.has_conflict ? s.pWait : s.pOk}`} title={dcl.details || ""}>{dcl.has_conflict ? "أفصح عن تعارض" : "لا تعارض"}</span> : <span className={`${s.pill} ${s.pOff}`}>لم يقدّم</span>}</td>
                      {isAdmin && <td><StatusButtons id={m.id} action={endMember} options={[{ value: "ended", label: "إنهاء العضوية", danger: true }]} /></td>}
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        ) : <p className={s.empty}>لا أعضاء مسجلون بعد.</p>}
        {ended.length > 0 && <p className={s.muted} style={{ marginTop: "0.75rem" }}>أعضاء سابقون: {ended.map((m) => `${m.full_name} (حتى ${m.ended_on})`).join("، ")}</p>}
      </section>

      <div className={s.grid2}>
        {isAdmin && (
          <section className={s.panel}>
            <h2>إضافة عضو</h2>
            <AdminForm action={addMember} submit="إضافة" fields={[
              { name: "full_name", label: "الاسم" },
              { name: "is_board", label: "الجهة", type: "select", options: [["yes", "مجلس النظارة"], ["no", "لجنة"]] },
              { name: "body", label: "اسم المجلس أو اللجنة", optional: true, placeholder: "مثال: لجنة المراجعة" },
              { name: "role", label: "الصفة", type: "select", options: [["member", "عضو"], ["chair", "رئيس"], ["secretary", "أمين سر"]] },
              { name: "independent", label: "الاستقلالية", type: "select", options: [["no", "غير مستقل"], ["yes", "مستقل (لا صلة له بالواقف أو الناظر أو المستفيدين)"]] },
              { name: "appointed_on", label: "تاريخ التعيين", type: "date", optional: true },
            ]} />
          </section>
        )}
        <section className={s.panel}>
          <h2>إقرار تعارض المصالح</h2>
          <p className={s.muted}>إقرار سنوي من كل عضو بوجود تعارض مصالح أو عدمه، حتى الدرجة الرابعة. يُسجَّل مرة لكل سنة.</p>
          {isStaff && active.length > 0 ? (
            <AdminForm action={addDeclaration} submit="تسجيل الإقرار" fields={[
              { name: "member_id", label: "العضو", type: "select", options: active.map((m) => [m.id, m.full_name] as [string, string]) },
              { name: "year", label: "السنة", type: "select", options: [[String(year), String(year)], [String(year - 1), String(year - 1)]] },
              { name: "has_conflict", label: "الإقرار", type: "select", options: [["no", "لا يوجد تعارض"], ["yes", "يوجد تعارض"]] },
              { name: "details", label: "تفاصيل التعارض", type: "textarea", optional: true },
            ]} />
          ) : <p className={s.empty}>أضف الأعضاء أولاً.</p>}
        </section>
        <section className={s.panel}>
          <h2>عدد اجتماعات المجلس سنوياً</h2>
          <p className={s.muted}>العدد الذي اعتمده الوقف في لائحته. به يُقاس G10: اجتماعات موثقة بحضور مسجل خلال 12 شهراً.</p>
          {isAdmin ? (
            <AdminForm compact action={saveMeetingsPerYear} submit="حفظ" fields={[{ name: "n", label: `الاجتماعات في السنة (الحالي: ${perYear})`, type: "number", placeholder: String(perYear) }]} />
          ) : <p><b>{perYear}</b> اجتماعات في السنة</p>}
        </section>
      </div>
    </div>
  );
}
