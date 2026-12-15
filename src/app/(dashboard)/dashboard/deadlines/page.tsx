import Link from "next/link";
import { createClient, getUser } from "@/lib/supabase/server";
import { getWaqfScope } from "@/lib/waqf-scope";
import { nowMs } from "@/lib/account";
import { loadCompliance } from "@/lib/compliance/load";
import { loadDateItems, loadHolidays, loadStoredDeadlines, riyadhToday, workingDaysLeft, type StoredDeadline } from "@/lib/deadlines";
import { addGawRequest, closeDeadline } from "@/lib/deadline-actions";
import AdminForm from "@/components/platform/AdminForm";
import { PageHead, Pill, s } from "@/components/platform/ui";

export const metadata = { title: "مواعيد الهيئة | مَشيد" };

const KIND_AR: Record<string, string> = { registration_update: "تحديث بيانات التسجيل", encumbrance_notice: "إبلاغ برهن أو استبدال", gaw_request: "طلب من الهيئة" };
const RULE_STATUS: Record<string, [string, string]> = { met: ["مستوفاة", "pOk"], partial: ["جزئياً", "pWait"], missing: ["ناقصة", "pOff"], failed: ["غير مستوفاة", "pBad"], expired: ["منتهية", "pBad"], na: ["لا تنطبق", "pOff"] };
const fmtDate = (iso: string) => new Date(iso + "T00:00:00Z").toLocaleDateString("ar-SA-u-nu-latn", { dateStyle: "medium", timeZone: "UTC" });

function DueBadge({ today, due, done, hol }: { today: string; due: string; done?: boolean; hol: Set<string> }) {
  if (done) return <span className={`${s.pill} ${s.pOk}`}>منجز</span>;
  const n = workingDaysLeft(today, due, hol);
  if (due < today) return <span className={`${s.pill} ${s.pBad}`}>متأخر{n ? ` ${Math.abs(n)} يوم عمل` : ""}</span>;
  if (due === today) return <span className={`${s.pill} ${s.pBad}`}>اليوم</span>;
  return <span className={`${s.pill} ${n <= 5 ? s.pWait : s.pNew}`}>باقٍ {n} يوم عمل</span>;
}

function OpenRow({ x, today, canClose, hol }: { x: StoredDeadline; today: string; canClose: boolean; hol: Set<string> }) {
  return (
    <tr>
      <td>
        <b>{x.title}</b>
        <div className={s.muted}>{KIND_AR[x.kind]} · {x.rule_code}{x.request_ref ? ` · مرجع الهيئة ${x.request_ref}` : ""}</div>
        {x.changes.length > 0 && <ul className={s.muted} style={{ margin: "0.35rem 0 0", paddingInlineStart: "1.1rem" }}>{x.changes.map((c, i) => <li key={i}>{c}</li>)}</ul>}
        {x.notes && <div className={s.muted}>{x.notes}</div>}
      </td>
      <td className={s.num}>{fmtDate(x.opened_on)}</td>
      <td className={s.num}>{fmtDate(x.due_date)}</td>
      <td><DueBadge today={today} due={x.due_date} hol={hol} /></td>
      {canClose && (
        <td style={{ minWidth: 230 }}>
          <details>
            <summary style={{ cursor: "pointer", fontWeight: 700, color: "var(--color-primary, #8561AD)" }}>تسجيل الرفع</summary>
            <AdminForm compact action={closeDeadline} hidden={{ id: x.id, action: "file" }} submit="حفظ" fields={[
              { name: "filed_on", label: "تاريخ الرفع للهيئة", type: "date" },
              { name: "filing_ref", label: "رقم الإيداع أو مرجع الرد" },
            ]} />
          </details>
          <details>
            <summary style={{ cursor: "pointer", color: "var(--text-muted)" }}>إلغاء</summary>
            <AdminForm compact action={closeDeadline} hidden={{ id: x.id, action: "cancel" }} submit="إلغاء الموعد" fields={[
              { name: "cancelled_reason", label: "السبب (مثل: تغيير أُدخل خطأً)" },
            ]} />
          </details>
        </td>
      )}
    </tr>
  );
}

export default async function DeadlinesPage() {
  const supabase = await createClient();
  const { data: { user } } = await getUser(supabase);
  const { data: profile } = await supabase.from("profiles").select("role, waqf_id, is_platform_admin").eq("id", user?.id).single();
  const scope = profile?.is_platform_admin ? await getWaqfScope() : null;
  const waqfId = scope && scope !== "all" ? scope : profile?.waqf_id;
  const canWrite = !!profile?.is_platform_admin || ["admin", "supervisor"].includes(profile?.role || "");
  const canClose = !!profile?.is_platform_admin || profile?.role === "admin";

  if (!waqfId) {
    return (
      <div className="fade-in">
        <PageHead title="مواعيد الهيئة" />
        <div className={`${s.alert} ${s.alertInfo}`}>{scope === "all" ? "اختر وقفاً محدداً من المبدّل." : "لا يوجد وقف مرتبط بحسابك."}</div>
      </div>
    );
  }

  const now = nowMs();
  const today = riyadhToday(now);
  const [{ rows, missingTable }, dates, compliance, { data: waqf }, hol] = await Promise.all([
    loadStoredDeadlines(supabase, waqfId),
    loadDateItems(supabase, waqfId, now),
    loadCompliance(supabase, waqfId, now),
    supabase.from("waqfs").select("gaw_registered_at").eq("id", waqfId).single(),
    loadHolidays(supabase),
  ]);
  const open = rows.filter((x) => x.status === "open");
  const closed = rows.filter((x) => x.status !== "open").sort((a, b) => b.due_date.localeCompare(a.due_date)).slice(0, 30);
  const overdue = open.filter((x) => x.due_date < today).length + dates.filter((x) => !x.done && (!x.due || x.due < today)).length;
  const in30 = (iso: string) => iso >= today && iso <= new Date(Date.parse(today) + 30 * 86_400_000).toISOString().slice(0, 10);
  const soon = open.filter((x) => in30(x.due_date)).length + dates.filter((x) => !x.done && x.due && in30(x.due)).length;
  const rules = ["R02", "R26", "R29"].map((code) => compliance?.results.find((r) => r.rule.code === code)).filter(Boolean);

  return (
    <div className="fade-in" style={{ display: "flex", flexDirection: "column", gap: "1.5rem" }}>
      <PageHead
        title="مواعيد الهيئة"
        lead="ما يجب رفعه للهيئة العامة للأوقاف وموعده: تحديث بيانات التسجيل خلال 15 يوم عمل من كل تغيير، والإبلاغ عن الرهن والاستبدال خلال 10 أيام عمل، والرد على طلبات الهيئة، ومواعيد التجديد الدورية."
        action={<Link href="/dashboard/calendar" className={`${s.btn} ${s.btnGhost}`}>التقويم</Link>}
      />

      {missingTable && <div className={`${s.alert} ${s.alertWarn}`}>جدول المواعيد غير موجود بعد في قاعدة البيانات (الترحيل 23).</div>}
      {!waqf?.gaw_registered_at && <div className={`${s.alert} ${s.alertInfo}`}>تاريخ تسجيل الوقف لدى الهيئة غير مسجل، فلا تُفتح مواعيد تحديث البيانات تلقائياً. <Link href="/dashboard/settings">أدخله في ملف الوقف</Link>.</div>}

      <section style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(180px, 1fr))", gap: "1rem" }}>
        <article className={s.panel}><div className={s.muted}>متأخرة</div><b style={{ fontSize: "1.8rem", color: overdue ? "#B42318" : undefined }}>{overdue}</b></article>
        <article className={s.panel}><div className={s.muted}>تستحق خلال 30 يوماً</div><b style={{ fontSize: "1.8rem" }}>{soon}</b></article>
        <article className={s.panel}><div className={s.muted}>مفتوحة للهيئة</div><b style={{ fontSize: "1.8rem" }}>{open.length}</b></article>
      </section>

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
        <h2>مفتوحة للهيئة</h2>
        <p className={s.muted}>تُفتح تلقائياً عند تغيير اسم الوقف أو صكه أو أغراضه أو نوعه، أو تعيين ناظر أو انتهاء نظارته، أو إضافة أصل أو بيعه، أو تعديل شروط الصك، أو رهن أصل أو استبداله. كل التغييرات قبل الرفع تُجمع في تحديث واحد، ومهلته من أول تغيير. أيام العمل من الأحد إلى الخميس ولا تُخصم الإجازات الرسمية.</p>
        {open.length ? (
          <div className={s.tableWrap}>
            <table className={s.table}>
              <thead><tr><th>الموعد</th><th>فُتح</th><th>آخر موعد</th><th>الحالة</th>{canClose && <th></th>}</tr></thead>
              <tbody>{open.map((x) => <OpenRow key={x.id} x={x} today={today} canClose={canClose} hol={hol} />)}</tbody>
            </table>
          </div>
        ) : <p className={s.empty}>لا شيء مفتوح للهيئة.</p>}
      </section>

      {canWrite && (
        <section className={s.panel}>
          <h2>تسجيل طلب من الهيئة</h2>
          <p className={s.muted}>طلب بيانات أو مستندات، أو إشعار تفتيش، بالموعد الذي حددته الهيئة. الطلب المتأخر عن موعده يجعل القاعدة R29 (حرجة) غير مستوفاة.</p>
          <div style={{ maxWidth: 560 }}>
            <AdminForm action={addGawRequest} submit="تسجيل الطلب" fields={[
              { name: "title", label: "موضوع الطلب" },
              { name: "request_ref", label: "رقم الطلب لدى الهيئة", optional: true },
              { name: "opened_on", label: "تاريخ وروده", type: "date" },
              { name: "due_date", label: "موعد الرد", type: "date" },
              { name: "notes", label: "ملاحظات", type: "textarea", optional: true },
            ]} />
          </div>
        </section>
      )}

      <section className={s.panel}>
        <h2>مواعيد دورية من بيانات الوقف</h2>
        <p className={s.muted}>تُحسب من التواريخ المسجلة ولا تحتاج إدخالاً: تتحدث بتحديث السجل نفسه.</p>
        <div className={s.tableWrap}>
          <table className={s.table}>
            <thead><tr><th>الموعد</th><th>القاعدة</th><th>التاريخ</th><th>الحالة</th></tr></thead>
            <tbody>
              {dates.map((x) => (
                <tr key={x.key}>
                  <td><Link href={x.href} style={{ fontWeight: 700, color: "inherit" }}>{x.title}</Link><div className={s.muted}>{x.detail}</div></td>
                  <td className={s.num}>{x.rule}</td>
                  <td className={s.num}>{x.due ? fmtDate(x.due) : "—"}</td>
                  <td>{x.due ? <DueBadge today={today} due={x.due} done={x.done} hol={hol} /> : <span className={`${s.pill} ${s.pBad}`}>غير مسجل</span>}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>

      {closed.length > 0 && (
        <section className={s.panel}>
          <h2>السجل</h2>
          <div className={s.tableWrap}>
            <table className={s.table}>
              <thead><tr><th>الموعد</th><th>آخر موعد</th><th>النتيجة</th></tr></thead>
              <tbody>
                {closed.map((x) => (
                  <tr key={x.id}>
                    <td><b>{x.title}</b><div className={s.muted}>{KIND_AR[x.kind]}{x.changes.length ? ` · ${x.changes.join("، ")}` : ""}</div></td>
                    <td className={s.num}>{fmtDate(x.due_date)}</td>
                    <td>
                      {x.status === "filed"
                        ? <><span className={`${s.pill} ${x.filed_on! > x.due_date ? s.pWait : s.pOk}`}>{x.filed_on! > x.due_date ? "رُفع متأخراً" : "رُفع في موعده"}</span><div className={s.muted}>{fmtDate(x.filed_on!)} · {x.filing_ref}</div></>
                        : <><span className={`${s.pill} ${s.pOff}`}>ملغى</span><div className={s.muted}>{x.cancelled_reason}</div></>}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      )}
    </div>
  );
}
