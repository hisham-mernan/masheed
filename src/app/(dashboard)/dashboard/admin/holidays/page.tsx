import { notFound } from "next/navigation";
import AdminForm from "@/components/platform/AdminForm";
import AdminTabs from "@/components/platform/AdminTabs";
import { PageHead, s } from "@/components/platform/ui";
import { getAccountContext, nowMs } from "@/lib/account";
import { addHoliday, removeHoliday } from "@/lib/holiday-actions";

export const metadata = { title: "العطل الرسمية | إدارة مَشيد" };

const fmt = (iso: string) => new Date(iso + "T00:00:00Z").toLocaleDateString("ar-SA-u-nu-latn", { weekday: "long", day: "numeric", month: "long", year: "numeric", timeZone: "UTC" });

// Official holidays: working-day deadlines for every waqf skip them (migration 35)
export default async function AdminHolidaysPage() {
  const ctx = await getAccountContext();
  if (!ctx?.isPlatformAdmin) notFound();
  const { data: days } = await ctx.supabase.from("official_holidays").select("day, name").order("day", { ascending: false });
  const today = new Date(nowMs() + 3 * 3600_000).toISOString().slice(0, 10);
  const upcoming = (days || []).filter((d) => d.day >= today).reverse();
  const past = (days || []).filter((d) => d.day < today).slice(0, 30);

  const row = (d: { day: string; name: string }, canRemove: boolean) => (
    <tr key={d.day}>
      <td className={s.num}>{fmt(d.day)}</td>
      <td>{d.name}</td>
      <td>{canRemove ? <AdminForm compact action={removeHoliday} hidden={{ day: d.day }} fields={[]} submit="حذف" /> : "—"}</td>
    </tr>
  );

  return (
    <div className="fade-in">
      <PageHead title="العطل الرسمية" lead="أيام العطل الرسمية المعلنة في المملكة. مواعيد أيام العمل لكل الأوقاف (تحديثات الهيئة، إبلاغات الرهن، الرد على المستفيدين) لا تحسبها، كما لا تحسب الجمعة والسبت." />
      <AdminTabs active="holidays" />
      <div className={`${s.alert} ${s.alertInfo}`} style={{ marginBottom: "1rem" }}>أضف كل يوم عطلة على حدة بعد إعلانه رسمياً، ومنها أيام عيدي الفطر والأضحى. يُطبَّق على المواعيد التي تُفتح بعد الإضافة، ولا يغيّر موعداً فُتح قبلها.</div>

      <section className={s.panel} style={{ marginBottom: "1.25rem" }}>
        <h2>إضافة يوم عطلة</h2>
        <AdminForm action={addHoliday} submit="إضافة" fields={[
          { name: "day", label: "التاريخ", type: "date" },
          { name: "name", label: "المناسبة", placeholder: "مثال: عيد الفطر" },
        ]} />
      </section>

      <section className={s.panel}>
        <h2>القادمة ({upcoming.length})</h2>
        {upcoming.length ? (
          <div className={s.tableWrap}><table className={s.table}><thead><tr><th>اليوم</th><th>المناسبة</th><th></th></tr></thead><tbody>{upcoming.map((d) => row(d, true))}</tbody></table></div>
        ) : <p className={s.muted}>لا عطل قادمة مسجلة.</p>}
        {past.length > 0 && (
          <details style={{ marginTop: "1rem" }}>
            <summary className={s.muted} style={{ cursor: "pointer" }}>السابقة ({past.length})</summary>
            <div className={s.tableWrap}><table className={s.table}><tbody>{past.map((d) => row(d, false))}</tbody></table></div>
          </details>
        )}
      </section>
    </div>
  );
}
