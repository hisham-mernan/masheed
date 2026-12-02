// وقف مَشيد website — copy. Ported from the Masheed Design System (ui_kits/waqf-website).
// The site lists only real opportunities and takes no payments, so the copy that described
// the design's wallet and in-site checkout now describes registering interest instead.

export const MAIN_URL = process.env.NEXT_PUBLIC_MAIN_URL || "https://masheedwaqf.com";
export const SYSTEM_URL = process.env.NEXT_PUBLIC_SYSTEM_URL || "https://system.masheedwaqf.com";

export const WQ_FAQ: [string, string][] = [
  ["هل يُدفع أي مال على المنصة؟", "لا. المنصة تعرض الفرص وتسجّل الاهتمام فقط؛ لا تقبل أموالاً، ولا تُباع عليها حصص ولا تُتداول."],
  ["كيف تُختار الفرص قبل عرضها؟", "يتقدم الوقف بطلب إدراج، فيراجعه مختصّ من مَشيد، ثم يعتمده مختصّ آخر. لا تُعتمد فرصة دون ترخيص ساري لجمع التبرعات من الهيئة العامة للأوقاف، وتُسحب إذا انتهى الترخيص."],
  ["ماذا يحدث بعد تسجيل اهتمامي؟", "يتواصل معك فريق وقف مَشيد بتفاصيل الفرصة وما يلزم لأي خطوة تالية وفق الأنظمة. التسجيل لا يُلزمك بشيء."],
  ["هل أحتاج حساباً لأسجّل اهتمامي؟", "لا. يمكنك التسجيل باسمك ورقم جوالك. إن أنشأت حساباً تظهر لك الفرص التي سجّلت اهتمامك بها وحالة كل منها."],
  ["هل توجد عوائد مضمونة؟", "لا تعرض المنصة عوائد ولا تعد بها. أي التزام يتم خارج المنصة وفق الشروط والأنظمة الخاصة بكل فرصة."],
];
