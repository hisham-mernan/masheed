import { notFound } from "next/navigation";
import AdminForm from "@/components/platform/AdminForm";
import AdminTabs from "@/components/platform/AdminTabs";
import { PageHead, s } from "@/components/platform/ui";
import { getAccountContext, nowMs } from "@/lib/account";
import { saveAvailability, saveExpert, setExpertAvailable } from "@/lib/expert-actions";

export const metadata = { title: "المستشارون | إدارة مَشيد" };

const TYPES: [string, string][] = [["sharia", "شرعي"], ["legal", "قانوني"], ["financial", "مالي"], ["technical", "فني"]];
const TYPE_AR = Object.fromEntries(TYPES);
const DAYS = ["الأحد", "الإثنين", "الثلاثاء", "الأربعاء", "الخميس", "الجمعة", "السبت"];
const hm = (t: string) => t.slice(0, 5);

// Internal: the consultants Masheed assigns to consultation requests, and when each works
export default async function AdminExpertsPage() {
  const ctx = await getAccountContext();
  if (!ctx?.isPlatformAdmin) notFound();
  const [{ data: experts }, { data: hours }, { data: upcoming }] = await Promise.all([
    ctx.supabase.from("experts").select("id, name, type, specialty, bio, available").order("available", { ascending: false }).order("name"),
    ctx.supabase.from("expert_availability").select("expert_id, weekday, start_time, end_time").order("start_time"),
    ctx.supabase.from("bookings").select("expert_id").eq("status", "confirmed").gte("starts_at", new Date(nowMs()).toISOString()).not("expert_id", "is", null),
  ]);
  const sessions = new Map<string, number>();
  (upcoming || []).forEach((b) => sessions.set(b.expert_id!, (sessions.get(b.expert_id!) || 0) + 1));

  return (
    <div className="fade-in">
      <PageHead title="المستشارون" lead="قائمة داخلية لفريق مَشيد: لا تظهر للأوقاف. عند طلب جلسة، يُعيَّن من هذه القائمة من يعمل في وقتها وليس مشغولاً." />
      <AdminTabs active="experts" />

      <section className={s.panel} style={{ marginBottom: "1.25rem" }}>
        <details>
          <summary style={{ cursor: "pointer", fontWeight: 800 }}>إضافة مستشار +</summary>
          <AdminForm action={saveExpert} submit="إضافة" fields={[
            { name: "name", label: "الاسم" },
            { name: "type", label: "التخصص", type: "select", options: TYPES },
            { name: "specialty", label: "مجال الخبرة", optional: true },
            { name: "bio", label: "ملاحظات داخلية", type: "textarea", optional: true },
          ]} />
        </details>
      </section>

      <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fill, minmax(320px, 1fr))", gap: "1rem" }}>
        {experts?.length ? experts.map((e) => {
          const mine = (hours || []).filter((h) => h.expert_id === e.id);
          const dayText = (d: number) => mine.filter((h) => h.weekday === d).map((h) => `${hm(h.start_time)}-${hm(h.end_time)}`).join("، ");
          return (
            <section key={e.id} className={s.panel} style={{ opacity: e.available ? 1 : 0.75 }}>
              <div style={{ display: "flex", justifyContent: "space-between", gap: 8, alignItems: "flex-start" }}>
                <div>
                  <h3 style={{ margin: 0 }}>{e.name}</h3>
                  <div className={s.muted}>{TYPE_AR[e.type || ""] || e.type}{e.specialty ? ` · ${e.specialty}` : ""}</div>
                </div>
                <span className={`${s.pill} ${e.available ? s.pOk : s.pOff}`}>{e.available ? "متاح" : "موقوف"}</span>
              </div>
              {e.bio && <p className={s.muted} style={{ whiteSpace: "pre-wrap" }}>{e.bio}</p>}
              <p className={s.muted} style={{ margin: "0.5rem 0" }}>جلسات قادمة: {sessions.get(e.id) || 0}</p>
              <div className={s.summary} style={{ marginBottom: "0.75rem" }}>
                {DAYS.map((name, d) => <div key={d}><span>{name}</span><b dir="ltr">{dayText(d) || "—"}</b></div>)}
              </div>
              <details>
                <summary style={{ cursor: "pointer", fontSize: "0.85rem", fontWeight: 700 }}>أوقات العمل</summary>
                <p className={s.muted}>بتوقيت الرياض، مثل 09:00-17:00. اترك اليوم فارغاً إن لم يعمل فيه.</p>
                <AdminForm compact action={saveAvailability} hidden={{ id: e.id }} submit="حفظ الأوقات" fields={DAYS.map((name, d) => ({ name: `d${d}`, label: name, optional: true, placeholder: "09:00-17:00", defaultValue: dayText(d).split("، ")[0] || "" }))} />
              </details>
              <details>
                <summary style={{ cursor: "pointer", fontSize: "0.85rem", fontWeight: 700 }}>تعديل البيانات</summary>
                <AdminForm compact action={saveExpert} hidden={{ id: e.id }} submit="حفظ" fields={[
                  { name: "name", label: "الاسم", defaultValue: e.name },
                  { name: "type", label: "التخصص", type: "select", options: TYPES, defaultValue: e.type || "sharia" },
                  { name: "specialty", label: "مجال الخبرة", optional: true, defaultValue: e.specialty || "" },
                  { name: "bio", label: "ملاحظات داخلية", type: "textarea", optional: true, defaultValue: e.bio || "" },
                ]} />
              </details>
              <div style={{ marginTop: "0.5rem" }}>
                <AdminForm compact action={setExpertAvailable} hidden={{ id: e.id, available: String(!e.available) }} fields={[]} submit={e.available ? "إيقاف عن التعيين" : "إعادة التفعيل"} />
              </div>
            </section>
          );
        }) : <p className={s.muted}>لا يوجد مستشارون بعد. أضف أول مستشار ليبدأ قبول طلبات الجلسات.</p>}
      </div>
    </div>
  );
}
