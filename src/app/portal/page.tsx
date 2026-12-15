import { redirect } from "next/navigation";
import { createClient, getUser } from "@/lib/supabase/server";
import { portalSignOut, submitDataUpdate, submitRequest } from "@/lib/portal-actions";
import AdminForm from "@/components/platform/AdminForm";
import { Pill, s } from "@/components/platform/ui";
import styles from "./portal.module.css";
import SubmitButton from "@/components/SubmitButton";

export const metadata = { title: "بوابة المستفيد | مَشيد" };

const SAR = (n: number | string | null) => Number(n || 0).toLocaleString("en-US", { maximumFractionDigits: 2 });
const fmtDate = (iso: string) => new Date(iso.slice(0, 10) + "T00:00:00Z").toLocaleDateString("ar-SA-u-nu-latn", { dateStyle: "medium", timeZone: "UTC" });
const KIND_AR: Record<string, string> = { inquiry: "استفسار", complaint: "شكوى", data_update: "تحديث بيانات" };
const REQ_STATUS: Record<string, [string, string]> = { open: ["قيد المراجعة", "pWait"], answered: ["تم الرد", "pOk"], rejected: ["مرفوض", "pBad"] };
const PAY_STATUS: Record<string, [string, string]> = { unpaid: ["لم يُحوَّل بعد", "pWait"], transferred: ["حُوِّل", "pOk"] };

type Me = { beneficiary_name: string; waqf_name: string; beneficiary_class: string | null; shares_owned: number; total_shares: number; wallet_balance: number; status: string; iban_last4: string | null; address: string | null; verified_at: string | null; response_days: number };

export default async function PortalPage() {
  const supabase = await createClient();
  const { data: { user } } = await getUser(supabase);
  if (!user) redirect("/login");
  const { data: access } = await supabase.rpc("my_access");
  const row = Array.isArray(access) ? access[0] : access;
  if (!row?.is_beneficiary) redirect("/dashboard");

  const [{ data: meRows }, { data: payouts }, { data: statements }, { data: requests }] = await Promise.all([
    supabase.rpc("portal_me"),
    supabase.rpc("portal_payouts"),
    supabase.rpc("portal_statements"),
    supabase.from("beneficiary_requests").select("id, kind, subject, body, proposed, status, response, due_date, responded_at, created_at").order("created_at", { ascending: false }).limit(50),
  ]);
  const me = (Array.isArray(meRows) ? meRows[0] : meRows) as Me | null;

  const header = (
    <header className={styles.top}>
      <img src="/brand/masheed-lockup.svg" alt="مَشيد" />
      <form action={portalSignOut}><SubmitButton pendingText="جارٍ الخروج…">تسجيل الخروج</SubmitButton></form>
    </header>
  );

  if (!me) {
    return (
      <div className={styles.shell}>
        {header}
        <main className={styles.main}>
          <div className={`${s.alert} ${s.alertWarn}`}>دخولك غير مرتبط بسجل مستفيد حالياً. تواصل مع إدارة الوقف.</div>
        </main>
      </div>
    );
  }

  const pct = Number(me.total_shares) > 0 ? (Number(me.shares_owned) / Number(me.total_shares)) * 100 : 0;
  const received = (payouts || []).filter((p: { status: string }) => p.status === "transferred").reduce((sum: number, p: { amount: number }) => sum + Number(p.amount), 0);

  return (
    <div className={styles.shell}>
      {header}
      <main className={styles.main}>
        <div className={styles.hello}>
          <h1>مرحباً {me.beneficiary_name}</h1>
          <p>{me.waqf_name}{me.beneficiary_class ? ` · مصرف ${me.beneficiary_class}` : ""}</p>
        </div>

        {me.status !== "active" && <div className={`${s.alert} ${s.alertWarn}`}>استحقاقك موقوف حالياً. للاستفسار أرسل طلباً أدناه.</div>}

        <section className={styles.kpis}>
          <div className={styles.kpi}><span>حصتك</span><b>{pct.toFixed(2)}%</b><small>{SAR(me.shares_owned)} من {SAR(me.total_shares)} سهم</small></div>
          <div className={styles.kpi}><span>مستحق لم يُحوَّل بعد</span><b>{SAR(me.wallet_balance)} ر.س</b></div>
          <div className={styles.kpi}><span>حُوِّل إليك</span><b>{SAR(received)} ر.س</b><small>آخر {(payouts || []).length} توزيعة</small></div>
          <div className={styles.kpi}><span>حساب الصرف</span><b dir="ltr">{me.iban_last4 ? `•••• ${me.iban_last4}` : "—"}</b><small>{me.iban_last4 ? "الآيبان المسجل لدى الوقف" : "لا آيبان مسجل؛ اطلب تحديثه أدناه"}</small></div>
        </section>

        <section className={s.panel}>
          <h2>توزيعاتك</h2>
          {payouts?.length ? (
            <div className={s.tableWrap}>
              <table className={s.table}>
                <thead><tr><th>التاريخ</th><th>المبلغ</th><th>الأسهم وقتها</th><th>الحالة</th></tr></thead>
                <tbody>
                  {payouts.map((p: { distribution_date: string; amount: number; shares_at_time: number; status: string }, i: number) => (
                    <tr key={i}>
                      <td className={s.num}>{p.distribution_date ? fmtDate(p.distribution_date) : "—"}</td>
                      <td className={s.num}>{SAR(p.amount)} ر.س</td>
                      <td className={s.num}>{SAR(p.shares_at_time)}</td>
                      <td><Pill map={PAY_STATUS} value={p.status} /></td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ) : <p className={s.empty}>لا توزيعات بعد.</p>}
        </section>

        <section className={s.panel}>
          <h2>القوائم المالية المشاركة مع المستفيدين</h2>
          {statements?.length ? (
            <div className={s.tableWrap}>
              <table className={s.table}>
                <thead><tr><th>الفترة</th><th>الإيرادات</th><th>المصروفات</th><th>الموزَّع</th></tr></thead>
                <tbody>
                  {statements.map((x: { id: string; period_start: string; period_end: string; income: number; expenses: number; distributed: number; note: string | null }) => (
                    <tr key={x.id}>
                      <td>{fmtDate(x.period_start)} – {fmtDate(x.period_end)}{x.note && <div className={s.muted}>{x.note}</div>}</td>
                      <td className={s.num}>{SAR(x.income)} ر.س</td>
                      <td className={s.num}>{SAR(x.expenses)} ر.س</td>
                      <td className={s.num}>{SAR(x.distributed)} ر.س</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ) : <p className={s.empty}>لم تُنشر قوائم بعد.</p>}
        </section>

        <section className={s.panel}>
          <h2>طلباتك</h2>
          <p className={s.muted}>تلتزم إدارة الوقف بالرد خلال {me.response_days} أيام عمل.</p>
          {requests?.length ? (
            <div className={s.tableWrap}>
              <table className={s.table}>
                <thead><tr><th>الطلب</th><th>أُرسل</th><th>الحالة</th></tr></thead>
                <tbody>
                  {requests.map((r) => (
                    <tr key={r.id}>
                      <td>
                        <b>{r.subject}</b> <span className={s.muted}>· {KIND_AR[r.kind]}</span>
                        <div className={s.muted} style={{ whiteSpace: "pre-wrap" }}>{r.body}</div>
                        {r.response && <div style={{ marginTop: "0.4rem", whiteSpace: "pre-wrap" }}><b>الرد:</b> {r.response}</div>}
                      </td>
                      <td className={s.num}>{fmtDate(r.created_at)}</td>
                      <td><Pill map={REQ_STATUS} value={r.status} />{r.status === "open" && <div className={s.muted}>الرد قبل {fmtDate(r.due_date)}</div>}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ) : <p className={s.empty}>لم ترسل طلبات بعد.</p>}
        </section>

        <div className={s.grid2}>
          <section className={s.panel}>
            <h2>استفسار أو شكوى</h2>
            <AdminForm action={submitRequest} submit="إرسال" fields={[
              { name: "kind", label: "النوع", type: "select", options: [["inquiry", "استفسار"], ["complaint", "شكوى"]] },
              { name: "subject", label: "العنوان" },
              { name: "body", label: "التفاصيل", type: "textarea" },
            ]} />
          </section>
          <section className={s.panel}>
            <h2>تحديث بياناتي</h2>
            <p className={s.muted}>العنوان المسجل: {me.address || "غير مسجل"}. تُطبَّق التحديثات بعد مراجعة إدارة الوقف.</p>
            <AdminForm action={submitDataUpdate} submit="إرسال طلب التحديث" fields={[
              { name: "address", label: "العنوان الوطني الجديد", optional: true },
              { name: "iban", label: "الآيبان الجديد", optional: true, placeholder: "SA0000000000000000000000" },
              { name: "note", label: "ملاحظة", type: "textarea", optional: true },
            ]} />
          </section>
        </div>
      </main>
    </div>
  );
}
