import type { Metadata } from "next";
import Icon, { type IconName } from "@/components/site/Icon";
import { Checks, WbCta, WbFaq, WbHead, WbPageHead, WqShell } from "@/components/site/parts";
import { SYSTEM_URL, WQ_FAQ } from "@/components/site/data";
import { getListings } from "@/lib/listings";

export const dynamic = "force-dynamic";

export const metadata: Metadata = {
  title: "عن المنصة | وقف مَشيد",
  description: "منصة لعرض الفرص الوقفية المعتمدة وتسجيل الاهتمام بها، مرتبطة بنظام مَشيد لإدارة الأوقاف، دون أي دفع على المنصة.",
};

export default async function AboutPage() {
  const open = (await getListings()).length;
  return (
    <WqShell openCount={open}>
      <WbPageHead crumbs={[[null, "عن المنصة"]]} title="منصة لعرض الفرص الوقفية المعتمدة"
        lead="إذا كان نظام مَشيد هو البيئة التي تُدار فيها الجهة الوقفية من الداخل، فإن وقف مَشيد هو النافذة التي تُعرض منها فرصها المعتمدة على المهتمين، لتسجيل الاهتمام فقط." />
      <section className="wb-sec" style={{ paddingTop: 72 }}>
        <div className="wb-wrap wb-grid3">
          {([["eye", "نافذة واحدة للفرص", "تفاصيل الفرصة ومستنداتها والوقف الذي يعرضها في مكانٍ واحد."], ["shield", "مراجعتان وترخيص", "مختصّان مختلفان يراجعان الفرصة، ولا تُعرض دون ترخيص ساري لجمع التبرعات."], ["layers", "ربط مباشر مع نظام مَشيد", "يُبنى الإدراج على سجلات الوقف في النظام: الصك والأصول والقوائم ومؤشر الامتثال."]] as [IconName, string, string][]).map(([i, t, d]) => (
            <div key={t} className="wb-card"><span className="wb-ico"><Icon n={i} s={22} /></span><h3 className="wb-h3">{t}</h3><p className="wb-p">{d}</p></div>
          ))}
        </div>
      </section>
      <section className="wb-sec wb-sec--canvas">
        <div className="wb-wrap">
          <WbHead center eyebrow="مسار الإدراج" title="كيف تصل الفرصة الوقفية إلى العرض." />
          <div className="wq-how wq-how--5">
            {([["send", "طلب إدراج", "يتقدم الوقف بطلبه من نظام مَشيد"], ["fileText", "الترخيص والمستندات", "ترخيص جمع التبرعات والصكوك والتقييمات"], ["search", "مراجعة أولى", "من مختصّ في مَشيد"], ["checkSquare", "اعتماد", "من مختصّ ثانٍ غير المراجع الأول"], ["eye", "عرض", "لتسجيل الاهتمام فقط"]] as [IconName, string, string][]).map(([i, t, d], n) => (
              <div key={t} className="wq-how__s"><span className="wq-how__n wb-num">{n + 1}</span><span className="wb-ico"><Icon n={i} s={22} /></span><h3 className="wb-h3">{t}</h3><p className="wb-p">{d}</p></div>
            ))}
          </div>
        </div>
      </section>
      <section className="wb-sec">
        <div className="wb-wrap wb-grid2">
          {([["على المنصة", ["استعراض الفرص ومقارنتها", "قراءة تفاصيل الأصل والوقف", "تسجيل الاهتمام باسمك وجوالك", "متابعة اهتماماتك من حسابك"]], ["ما لا تفعله المنصة", ["لا تقبل أي مال", "لا تبيع حصصاً ولا تتداولها", "لا تعد بعوائد", "لا تُلزمك بشيء عند تسجيل الاهتمام"]]] as [string, string[]][]).map(([t, l]) => (
            <div key={t} className="wb-card"><h3 className="wb-h3" style={{ fontSize: 24 }}>{t}</h3><Checks items={l} /></div>
          ))}
        </div>
      </section>
      <section className="wb-sec" style={{ paddingTop: 0 }}>
        <div className="wb-wrap wb-split">
          <div className="wb-split__aside"><span className="wb-eyebrow">الأسئلة الشائعة</span><h2 className="wb-h2">عن المنصة.</h2></div>
          <WbFaq items={WQ_FAQ} />
        </div>
      </section>
      <WbCta title="جهة وقفية لديها فرصة؟" text="قدّم طلب الإدراج من نظام مَشيد بعد استيفاء متطلبات الجاهزية وترخيص جمع التبرعات."
        actions={<a className="wb-btn wb-btn--light wb-btn--lg" href={SYSTEM_URL + "/contact"}>اطلب إدراج فرصة</a>} />
    </WqShell>
  );
}
