import type { Metadata } from "next";
import Link from "next/link";
import Icon, { type IconName } from "@/components/site/Icon";
import { OpCard, WbCta, WbFaq, WbHead, WqShell } from "@/components/site/parts";
import InterestForm from "@/components/site/InterestForm";
import { WQ_FAQ } from "@/components/site/data";
import { getListings } from "@/lib/listings";

export const dynamic = "force-dynamic";

export const metadata: Metadata = {
  title: "وقف مَشيد | فرص وقفية معتمدة",
  description: "فرص من أوقاف مرخص لها بجمع التبرعات، تمر بمراجعتين مستقلتين قبل عرضها. سجّل اهتمامك ويتواصل معك الفريق؛ لا يُدفع أي مال على المنصة.",
};

const REVIEW = ["طلب إدراج من الوقف", "تحقق من ترخيص جمع التبرعات", "مراجعة أولى للبيانات والمستندات", "اعتماد من مراجع ثانٍ", "العرض لتسجيل الاهتمام"];

// investment.masheedwaqf.com home: real listings only, for viewing and registering interest.
// Until counsel rules on per-share listings, nothing is sold, bought or traded here.
export default async function Home() {
  const listings = await getListings();
  const open = listings;
  const stats: [IconName, string, string][] = [
    open.length ? ["briefcase", String(open.length), "فرص معروضة الآن"] : ["briefcase", "قريباً", "الفرص الأولى قيد المراجعة"],
    ["layers", "2", "مراجعتان مستقلتان قبل عرض أي فرصة"],
    ["shield", "ترخيص", "كل فرصة من وقف مرخص له بجمع التبرعات"],
    ["lock", "0 ر.س", "لا يُدفع أي مال على المنصة"],
  ];

  return (
    <WqShell openCount={open.length}>
      <section className="wb-hero">
        <div className="wb-wrap">
          <div className="wb-hero__panel wb-hero__panel--split">
            <div className="wb-hero__copy">
              <span className="wb-eyebrow"><Icon n="shield" s={14} />كل فرصة تمر بمراجعتين مستقلتين قبل عرضها</span>
              <h1 className="wb-h1">فرص وقفية معتمدة، بشفافيةٍ كاملة.</h1>
              <p className="wb-lead">فرص من أوقاف مرخص لها بجمع التبرعات من الهيئة العامة للأوقاف: عقارية وزراعية وتعليمية وصحية، بتفاصيلها ومستنداتها. اطّلع وسجّل اهتمامك، ويتواصل معك الفريق.</p>
              <div className="wb-hero__cta">
                <Link className="wb-btn wb-btn--pri wb-btn--lg" href="/opportunities">تصفّح الفرص</Link>
                <Link className="wb-btn wb-btn--ghost wb-btn--lg" href="/about">كيف تعمل المنصة</Link>
              </div>
              <div className="wb-hero__note">
                {["ترخيص جمع تبرعات ساري", "مراجعتان قبل العرض", "لا دفع على المنصة"].map((t) => <span key={t}><Icon n="check" s={15} w={2.5} />{t}</span>)}
              </div>
            </div>
            <div className="wq-hv" aria-hidden="true">
              <span className="wq-hv__ring" />
              <div className="wq-hv__chip">
                <span className="wb-float__i wb-float__i--ok" style={{ width: 36, height: 36 }}><Icon n="shield" s={18} /></span>
                <div><b>لا تُعرض فرصةٌ قبل أن تُراجَع</b><span>مراجعتان من شخصين مختلفين</span></div>
              </div>
              <div className="wq-hv__card">
                <h3>مسار إدراج الفرصة</h3>
                <ol className="wq-steps">
                  {REVIEW.map((t, i) => <li key={t}><i className="wb-num">{i + 1}</i>{t}{i === REVIEW.length - 1 && <small>تُعرض هنا</small>}</li>)}
                </ol>
              </div>
              <div className="wq-hv__band">
                <img src="/brand/masheed-mark.svg" alt="" />
                <small>من منظومة مَشيد</small>
                <b>مرتبطة مباشرةً بنظام مَشيد لإدارة الأوقاف</b>
              </div>
            </div>
          </div>
          <div className="wb-stats">
            {stats.map(([i, b, t]) => (
              <div key={t} className="wb-stat"><span className="wb-ico"><Icon n={i} s={20} /></span><div><b className="wb-num">{b}</b><span>{t}</span></div></div>
            ))}
          </div>
        </div>
      </section>

      <section className="wb-sec" id="interest">
        <div className="wb-wrap">
          {open.length > 0 ? (
            <>
              <WbHead eyebrow="الفرص الوقفية" title="فرص معروضة الآن" action={<Link className="wb-link" href="/opportunities">كل الفرص<Icon n="arrow" s={16} /></Link>} />
              <div className="wb-grid3">{open.slice(0, 3).map((l) => <OpCard key={l.id} l={l} />)}</div>
            </>
          ) : (
            <div className="wq-empty">
              <div className="wq-empty__copy">
                <span className="wb-ico"><Icon n="calendar" s={26} /></span>
                <span className="wb-eyebrow">الفرص الوقفية</span>
                <h2 className="wb-h2">الفرص الأولى قيد المراجعة.</h2>
                <p className="wb-p">لا توجد فرص معروضة حالياً؛ كل فرصة تمر بالمراجعة كاملةً قبل عرضها. سجّل اهتمامك وسنتواصل معك عند عرض الفرص القادمة.</p>
              </div>
              <div className="wb-panel"><InterestForm /></div>
            </div>
          )}
        </div>
      </section>

      <section className="wb-sec wb-sec--canvas">
        <div className="wb-wrap">
          <WbHead center eyebrow="كيف تعمل المنصة" title="ثلاث خطوات، دون أي دفع على المنصة." />
          <div className="wq-how">
            {([["search", "اطّلع على الفرصة", "تفاصيلها ومستنداتها والوقف الذي يعرضها وترخيصه."], ["send", "سجّل اهتمامك", "باسمك ورقم جوالك، مع حساب أو دونه."], ["message", "يتواصل معك الفريق", "يشرح لك الفرصة وما يلزم لأي خطوة تالية، وفق الأنظمة."]] as [IconName, string, string][]).map(([i, t, d], n) => (
              <div key={t} className="wq-how__s"><span className="wq-how__n wb-num">{n + 1}</span><span className="wb-ico"><Icon n={i} s={22} /></span><h3 className="wb-h3">{t}</h3><p className="wb-p">{d}</p></div>
            ))}
          </div>
        </div>
      </section>

      <section className="wb-sec wb-band">
        <div className="wb-wrap wq-trust">
          <div className="wq-trust__copy">
            <span className="wb-eyebrow">الثقة تبدأ قبل أي التزام</span>
            <h2 className="wb-h2">لا تُعرض فرصةٌ قبل أن تُراجَع.</h2>
            <p className="wb-lead">يراجع الفرصة مختصّ من مَشيد، ثم يعتمدها مختصّ آخر، ولا تُعتمد دون ترخيص ساري لجمع التبرعات من الهيئة العامة للأوقاف. تُسحب الفرصة من العرض إذا انتهى الترخيص.</p>
            <Link className="wb-btn wb-btn--light" href="/about">تعرّف على مسار المراجعة</Link>
          </div>
          <div className="wq-indic">
            {[["2", "مراجعتان", "من شخصين مختلفين قبل العرض"], ["R27", "ترخيص جمع التبرعات", "شرط لعرض أي فرصة"], ["0", "مدفوعات على المنصة", "التسجيل اهتمام فقط"], ["فوري", "سحب الفرصة", "عند انتهاء الترخيص"]].map(([b, t, d]) => (
              <div key={t}><b className="wb-num">{b}</b><span>{t}</span><small>{d}</small></div>
            ))}
          </div>
        </div>
      </section>

      <section className="wb-sec">
        <div className="wb-wrap wb-split">
          <div className="wb-split__aside"><span className="wb-eyebrow">الأسئلة الشائعة</span><h2 className="wb-h2">قبل أن تسجّل اهتمامك.</h2></div>
          <WbFaq items={WQ_FAQ} />
        </div>
      </section>

      <WbCta title="اطّلع على الفرص الوقفية المعتمدة." text="تصفّح الفرص وسجّل اهتمامك بما يناسبك، وتابع اهتماماتك من حسابك."
        actions={<><Link className="wb-btn wb-btn--light wb-btn--lg" href="/opportunities">تصفّح الفرص</Link><Link className="wb-btn wb-btn--line wb-btn--lg" href="/auth/signup">أنشئ حسابك</Link></>} />
    </WqShell>
  );
}
