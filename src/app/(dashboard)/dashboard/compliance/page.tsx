import Link from "next/link";
import { createClient, getUser } from "@/lib/supabase/server";
import { getWaqfScope } from "@/lib/waqf-scope";
import { changeRole, removeMember, revokeInvite } from "@/lib/user-actions";
import AdminForm from "@/components/platform/AdminForm";
import StatusButtons from "@/components/dashboard/StatusButtons";
import { PageHead, s } from "@/components/platform/ui";

export const metadata = { title: "المستخدمون والصلاحيات | مَشيد" };

const ROLE_AR: Record<string, string> = { admin: "مدير الوقف", supervisor: "مشرف", auditor: "مراجع (مراقب مالي)", viewer: "قارئ فقط" };
const ROLE_RIGHTS: [string, string][] = [
  ["admin", "يدير ملف الوقف والمستخدمين والصك، ويعتمد ويقفل ويطبّق التحديثات."],
  ["supervisor", "يسجّل العمليات والأدلة ويطلب التوزيع والصرف، ويرد على ملاحظات المراجعة وطلبات المستفيدين."],
  ["auditor", "يقرأ كل السجلات وسجل التغييرات، ويسجّل ملاحظات المراجعة ويقفلها بعد الرد. لا يعدّل السجلات."],
  ["viewer", "يقرأ سجلات الوقف دون سجل التغييرات، ولا يعدّل شيئاً."],
];
const ACTION_AR: Record<string, string> = { INSERT: "إضافة", UPDATE: "تعديل", DELETE: "حذف" };
const roleOptions = (current: string) => ["viewer", "auditor", "supervisor", "admin"].sort((a, b) => (a === current ? -1 : b === current ? 1 : 0)).map((r) => [r, ROLE_AR[r]] as [string, string]);

export default async function UsersPage() {
  const supabase = await createClient();
  const { data: { user } } = await getUser(supabase);
  const { data: me } = await supabase.from("profiles").select("role, waqf_id, account_id, is_platform_admin").eq("id", user?.id).single();
  const scope = me?.is_platform_admin ? await getWaqfScope() : null;
  const waqfId = scope && scope !== "all" ? scope : me?.waqf_id;
  const isAdmin = !!me?.is_platform_admin || me?.role === "admin";
  const seesLog = !!me?.is_platform_admin || ["admin", "supervisor", "auditor"].includes(me?.role || "");

  if (!waqfId) {
    return (
      <div className="fade-in">
        <PageHead title="المستخدمون والصلاحيات" />
        <div className={`${s.alert} ${s.alertInfo}`}>{scope === "all" ? "اختر وقفاً محدداً من المبدّل." : "لا يوجد وقف مرتبط بحسابك."}</div>
      </div>
    );
  }

  const [{ data: users }, { data: invites }, { data: logs }, { data: waqf }] = await Promise.all([
    supabase.from("profiles").select("id, full_name, role, created_at").eq("waqf_id", waqfId).order("created_at"),
    isAdmin ? supabase.rpc("pending_invites", { p_waqf: waqfId }) : Promise.resolve({ data: [] as { id: string; email: string; role: string; expires_at: string }[] }),
    seesLog ? supabase.from("audit_logs").select("id, action, entity_type, created_at, profiles(full_name)").eq("waqf_id", waqfId).order("created_at", { ascending: false }).limit(20) : Promise.resolve({ data: [] }),
    supabase.from("waqfs").select("account_id, accounts(owner_id)").eq("id", waqfId).single(),
  ]);
  const ownerId = (waqf?.accounts as unknown as { owner_id: string | null } | null)?.owner_id;
  const pending = (invites || []) as { id: string; email: string; role: string; expires_at: string }[];

  return (
    <div className="fade-in" style={{ display: "flex", flexDirection: "column", gap: "1.5rem" }}>
      <PageHead
        title="المستخدمون والصلاحيات"
        lead="من يدخل نظام الوقف وبأي صلاحية، وآخر التغييرات المسجلة. يبقى للوقف مدير واحد على الأقل، ولا يغيّر أحد صلاحيته بنفسه."
        action={isAdmin ? <Link href="/dashboard/compliance/add" className={s.btn}>دعوة مستخدم</Link> : undefined}
      />

      <section className={s.panel}>
        <h2>المستخدمون ({(users || []).length})</h2>
        <div className={s.tableWrap}>
          <table className={s.table}>
            <thead><tr><th>الاسم</th><th>الصلاحية</th><th>انضم</th>{isAdmin && <th style={{ minWidth: 240 }}>تغيير الصلاحية</th>}{isAdmin && <th style={{ minWidth: 220 }}>إزالة</th>}</tr></thead>
            <tbody>
              {(users || []).map((u) => {
                const self = u.id === user?.id;
                const owner = u.id === ownerId;
                return (
                  <tr key={u.id}>
                    <td><b>{u.full_name || "بدون اسم"}</b>{self && <span className={s.muted}> (أنت)</span>}{owner && <div className={s.muted}>مالك الحساب</div>}</td>
                    <td>{ROLE_AR[u.role] || u.role}</td>
                    <td className={s.num}>{new Date(u.created_at).toLocaleDateString("ar-SA-u-nu-latn")}</td>
                    {isAdmin && (
                      <td>{self || owner ? <span className={s.muted}>—</span> : (
                        <AdminForm compact action={changeRole} hidden={{ user_id: u.id }} submit="حفظ" fields={[{ name: "role", label: "الصلاحية", type: "select", options: roleOptions(u.role) }]} />
                      )}</td>
                    )}
                    {isAdmin && (
                      <td>{self || owner ? <span className={s.muted}>—</span> : (
                        <details>
                          <summary style={{ cursor: "pointer", color: "#B42318", fontWeight: 700 }}>إزالة من الوقف</summary>
                          <AdminForm compact action={removeMember} hidden={{ user_id: u.id }} submit="إزالة" fields={[{ name: "reason", label: "السبب (يُحفظ في سجل التغييرات)" }]} />
                        </details>
                      )}</td>
                    )}
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
        <p className={s.muted} style={{ marginTop: "0.75rem" }}>المستخدم المُزال يبقى دخوله لكنه لا يرى شيئاً من الوقف، وتبقى أعماله السابقة منسوبة إليه.</p>
      </section>

      {isAdmin && pending.length > 0 && (
        <section className={s.panel}>
          <h2>دعوات لم تُستخدم</h2>
          <div className={s.tableWrap}>
            <table className={s.table}>
              <thead><tr><th>البريد</th><th>الصلاحية</th><th>تنتهي</th><th></th></tr></thead>
              <tbody>
                {pending.map((i) => (
                  <tr key={i.id}>
                    <td dir="ltr" style={{ textAlign: "right" }}>{i.email}</td>
                    <td>{ROLE_AR[i.role] || i.role}</td>
                    <td className={s.num}>{new Date(i.expires_at).toLocaleDateString("ar-SA-u-nu-latn")}</td>
                    <td><StatusButtons id={i.id} action={revokeInvite} options={[{ value: "revoke", label: "إلغاء الدعوة", danger: true }]} /></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      )}

      <section className={s.panel}>
        <h2>ما تتيحه كل صلاحية</h2>
        <div className={s.tableWrap}>
          <table className={s.table}>
            <tbody>{ROLE_RIGHTS.map(([r, d]) => <tr key={r}><td style={{ whiteSpace: "nowrap" }}><b>{ROLE_AR[r]}</b></td><td>{d}</td></tr>)}</tbody>
          </table>
        </div>
        <p style={{ marginTop: "0.75rem" }}><Link href="/dashboard/compliance/findings" style={{ color: "#8561AD", fontWeight: 700 }}>ملاحظات المراجعة ←</Link></p>
      </section>

      <section className={s.panel}>
        <h2>آخر التغييرات</h2>
        {!seesLog ? <p className={s.empty}>سجل التغييرات للمدير والمشرف والمراجع.</p> : (logs || []).length ? (
          <div className={s.tableWrap}>
            <table className={s.table}>
              <thead><tr><th>المستخدم</th><th>العملية</th><th>القسم</th><th>الوقت</th></tr></thead>
              <tbody>
                {(logs || []).map((l: { id: string; action: string; entity_type: string; created_at: string; profiles: unknown }) => (
                  <tr key={l.id}>
                    <td>{(l.profiles as { full_name?: string } | null)?.full_name || "النظام"}</td>
                    <td>{ACTION_AR[l.action] || l.action}</td>
                    <td>{l.entity_type}</td>
                    <td className={s.num}>{new Date(l.created_at).toLocaleString("ar-SA-u-nu-latn")}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : <p className={s.empty}>لا تغييرات مسجلة.</p>}
        {seesLog && <p style={{ marginTop: "0.75rem" }}><Link href="/dashboard/audit" style={{ color: "#8561AD" }}>سجل التغييرات الكامل ←</Link></p>}
      </section>
    </div>
  );
}
