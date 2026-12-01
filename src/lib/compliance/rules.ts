// The rule library from the Masheed Waqf Rulebook (built from the GAW regulations and the
// Waqf Governance Principles). Binding rules (R) make the regulatory score; guidance items (G)
// make the governance maturity score, grouped by principle P1–P7.

export type Severity = "critical" | "high" | "medium" | "guidance";
// Who a rule applies to. Unknown size tier → the large/medium rules apply (the stricter reading).
export type Scope = "all" | "large_medium" | "small_direct" | "large" | "has_investments" | "fundraising" | "has_products" | "encumbered" | "family_or_large" | "sole_nazir";
// auto: computed from the waqf's own records; evidence: proven by an item in the evidence register
export type Basis = "auto" | "evidence";

export type Rule = {
  code: string;
  title: string;
  severity: Severity;
  scope: Scope;
  basis: Basis;
  source: string;
  principle?: string;           // guidance only: P1–P7
  freshMonths?: number;         // evidence older than this no longer counts (annual items)
  evidenceHint?: string;        // what to upload or record
};

export const WEIGHT: Record<Severity, number> = { critical: 10, high: 6, medium: 3, guidance: 1 };
export const CRITICAL_CAP = 59;

export const RULES: Rule[] = [
  { code: "R01", title: "تسجيل الوقف لدى الهيئة خلال 30 يوم عمل من تاريخ الصك", severity: "high", scope: "all", basis: "auto", source: "لائحة النظارة م8؛ جدول المخالفات 7-3" },
  { code: "R02", title: "شهادة التسجيل سارية، والتحديثات تُرفع خلال 15 يوم عمل من كل تغيير", severity: "high", scope: "all", basis: "auto", source: "لائحة النظارة م8؛ جدول المخالفات 7-3" },
  { code: "R03", title: "لكل أصل صك ملكية ومسجل لدى الهيئة", severity: "high", scope: "all", basis: "auto", source: "لائحة النظارة م8؛ جدول المخالفات 3-3" },
  { code: "R04", title: "حساب بنكي واحد على الأقل باسم الوقف", severity: "critical", scope: "all", basis: "auto", source: "لائحة النظارة م15؛ جدول المخالفات 5-2" },
  { code: "R05", title: "كل الإيرادات والمدفوعات تمر عبر حسابات الوقف دون خلط", severity: "critical", scope: "all", basis: "auto", source: "لائحة النظارة م13، م15؛ جدول المخالفات 6-1، 6-2" },
  { code: "R06", title: "الصرف وفق مصارف الصك وحصصه", severity: "critical", scope: "all", basis: "evidence", source: "لائحة النظارة م9؛ جدول المخالفات 1-1 إلى 1-3", freshMonths: 15, evidenceHint: "سياسة التوزيع المعتمدة أو محضر يربط آخر توزيع بمصارف الصك" },
  { code: "R07", title: "لا يُترك مستحق دون صرف", severity: "critical", scope: "all", basis: "auto", source: "جدول المخالفات 4-1" },
  { code: "R08", title: "التوزيع وفق جدول الصك أو خلال 3 أشهر من نهاية السنة", severity: "medium", scope: "all", basis: "auto", source: "لائحة النظارة م13؛ جدول المخالفات 4-4" },
  { code: "R09", title: "أي خروج عن شرط الواقف بإذن من المحكمة", severity: "high", scope: "all", basis: "evidence", source: "لائحة النظارة م9؛ جدول المخالفات 1-4", freshMonths: 15, evidenceHint: "رقم إذن المحكمة، أو إقرار سنوي بعدم الخروج عن أي شرط" },
  { code: "R10", title: "سجل المستفيد يحوي كل حقول المستفيد الحقيقي", severity: "high", scope: "all", basis: "auto", source: "معايير المستفيد الحقيقي م5؛ جدول المخالفات 4-2" },
  { code: "R11", title: "التحقق من بيانات المستفيد الحقيقي خلال مدتها", severity: "high", scope: "all", basis: "auto", source: "معايير المستفيد الحقيقي م6" },
  { code: "R12", title: "قناة لاستفسارات المستفيدين وشكاواهم تعمل وتُجيب", severity: "medium", scope: "all", basis: "evidence", source: "لائحة النظارة م10؛ جدول المخالفات 4-3", evidenceHint: "وصف القناة (بريد، رقم، نموذج) ومدة الرد المعتمدة" },
  { code: "R13", title: "مشاركة القوائم المالية مع المستفيدين دورياً", severity: "medium", scope: "large_medium", basis: "evidence", source: "لائحة النظارة م10", freshMonths: 15, evidenceHint: "تاريخ آخر مشاركة وطريقتها" },
  { code: "R14", title: "الناظر مستوفٍ للشروط ومقيم في المملكة", severity: "high", scope: "all", basis: "auto", source: "لائحة النظارة م5؛ المستفيد الحقيقي م8؛ جدول المخالفات 5-1" },
  { code: "R15", title: "تعيين الناظر موثق لدى المحكمة مع صلاحياته وأجرته", severity: "high", scope: "all", basis: "auto", source: "لائحة النظارة م4" },
  { code: "R16", title: "اعتماد اللائحة الداخلية", severity: "medium", scope: "large_medium", basis: "evidence", source: "لائحة النظارة م9، م14؛ جدول المخالفات 5-4", evidenceHint: "اللائحة المعتمدة وتاريخ مراجعتها" },
  { code: "R17", title: "اعتماد سياسات التحصيل والتوزيع والاستثمار ومراجعتها", severity: "medium", scope: "large_medium", basis: "evidence", source: "لائحة النظارة م14؛ جدول المخالفات 5-5 إلى 5-7", evidenceHint: "السياسات المعتمدة وتاريخ المراجعة القادمة" },
  { code: "R18", title: "اعتماد الميزانية السنوية", severity: "medium", scope: "large_medium", basis: "evidence", source: "لائحة النظارة م15؛ جدول المخالفات 6-4", freshMonths: 15, evidenceHint: "قرار مجلس النظارة باعتماد ميزانية هذه السنة" },
  { code: "R19", title: "تدقيق القوائم المالية من مراجع مرخص من الهيئة السعودية للمراجعين والمحاسبين", severity: "high", scope: "large_medium", basis: "evidence", source: "لائحة النظارة م15؛ جدول المخالفات 6-5", freshMonths: 15, evidenceHint: "تقرير المراجع ورقم ترخيصه" },
  { code: "R20", title: "قائمة سنوية بالإيرادات والمصروفات", severity: "medium", scope: "small_direct", basis: "evidence", source: "لائحة النظارة م15؛ جدول المخالفات 6-6", freshMonths: 15, evidenceHint: "القائمة المعتمدة (تُطبع من مركز التقارير)" },
  { code: "R21", title: "رفع القوائم المالية للهيئة خلال المهلة", severity: "high", scope: "all", basis: "evidence", source: "لائحة النظارة م21؛ دليل النظارة", freshMonths: 15, evidenceHint: "رقم إيداع القوائم في بوابة الهيئة" },
  { code: "R22", title: "حفظ السجلات 10 سنوات وإمكانية استرجاعها", severity: "medium", scope: "all", basis: "evidence", source: "لائحة النظارة م20؛ جدول المخالفات 6-3", evidenceHint: "سياسة حفظ السجلات المعتمدة" },
  { code: "R23", title: "لا تعاقد مع الناظر أو أقاربه حتى الدرجة الثانية، والإفصاح للهيئة عن أي تعارض", severity: "high", scope: "all", basis: "auto", source: "لائحة النظارة م18" },
  { code: "R24", title: "الاستثمارات متوافقة مع الشريعة وضمن مستوى المخاطر المعتمد", severity: "high", scope: "has_investments", basis: "evidence", source: "لائحة النظارة م16؛ جدول المخالفات 2", freshMonths: 15, evidenceHint: "الرأي الشرعي وسياسة المخاطر المعتمدة" },
  { code: "R25", title: "مديرو الاستثمار ووسطاء الدفع مرخصون", severity: "high", scope: "has_investments", basis: "evidence", source: "لائحة النظارة م13؛ جدول المخالفات 2-7", evidenceHint: "أرقام تراخيص المديرين والوسطاء" },
  { code: "R26", title: "الاستبدال والرهن بإذن المحكمة، وإبلاغ الهيئة خلال 10 أيام عمل", severity: "high", scope: "encumbered", basis: "auto", source: "لائحة النظارة م12، م19؛ جدول المخالفات 3-2" },
  { code: "R27", title: "جمع التبرعات بترخيص من الهيئة وعبر حساب مخصص واحد", severity: "high", scope: "fundraising", basis: "evidence", source: "لائحة جمع التبرعات م7، م8؛ جدول المخالفات 2-4", evidenceHint: "رقم ترخيص جمع التبرعات" },
  { code: "R28", title: "التدريب على مكافحة غسل الأموال وتمويل الإرهاب وآلية الإبلاغ عن الاشتباه", severity: "medium", scope: "all", basis: "evidence", source: "لائحة النظارة م10، م14", freshMonths: 15, evidenceHint: "سجل التدريب وآلية الإبلاغ" },
  { code: "R29", title: "الرد على طلبات الهيئة وتمكين التفتيش", severity: "critical", scope: "all", basis: "evidence", source: "لائحة النظارة م21؛ جدول المخالفات 7-1، 7-2", freshMonths: 6, evidenceHint: "إقرار دوري بعدم وجود طلبات معلقة من الهيئة، أو مرجع آخر رد" },
  { code: "R30", title: "لا أصل معطل سنتين دون خطة إحياء", severity: "high", scope: "all", basis: "auto", source: "لائحة الأوقاف المجهولة والمعطلة م5، م19" },
  { code: "R31", title: "إبلاغ الهيئة بتغييرات المنتج الاستثماري خلال 5 أيام عمل، والتقرير السنوي خلال 3 أشهر", severity: "high", scope: "has_products", basis: "evidence", source: "لائحة المنتجات الاستثمارية م29–31", freshMonths: 15, evidenceHint: "مرجع آخر إبلاغ وآخر تقرير سنوي" },

  { code: "G01", title: "إتاحة الصك واللائحة وسياسة حقوق المستفيدين لأصحاب العلاقة", severity: "guidance", scope: "all", basis: "evidence", source: "P1-C-01", principle: "P1" },
  { code: "G02", title: "التقرير السنوي يبين شروط الواقف المطبقة وسبب عدم تطبيق أي منها", severity: "guidance", scope: "all", basis: "evidence", source: "P1-B-01", principle: "P1", freshMonths: 15 },
  { code: "G03", title: "تصنيف كل أصل: موقوف أو قابل للتصرف", severity: "guidance", scope: "all", basis: "auto", source: "P2-B-04", principle: "P2" },
  { code: "G04", title: "سياسة للتبرعات والهبات وتصنيف كل تبرع", severity: "guidance", scope: "all", basis: "evidence", source: "P2-B-05", principle: "P2" },
  { code: "G05", title: "تقييم الأصول خلال آخر 12 شهراً", severity: "guidance", scope: "all", basis: "auto", source: "P2-B-07", principle: "P2" },
  { code: "G06", title: "تمويل الصيانة قبل التوزيع", severity: "guidance", scope: "all", basis: "evidence", source: "P2-B-01", principle: "P2", freshMonths: 15 },
  { code: "G07", title: "سياسة إحلال للناظر بحد أدنى من المؤهلات", severity: "guidance", scope: "all", basis: "evidence", source: "P2-D-01/02", principle: "P2" },
  { code: "G08", title: "توثيق معايير التوزيع والأولوية والإفصاح عنها", severity: "guidance", scope: "all", basis: "evidence", source: "P3-A-06/07", principle: "P3" },
  { code: "G09", title: "تقارير دورية للمستفيدين المسمَّين", severity: "guidance", scope: "all", basis: "evidence", source: "P3-D-02", principle: "P3", freshMonths: 15 },
  { code: "G10", title: "اجتماع المجلس بالعدد المطلوب وتسجيل حضور كل عضو", severity: "guidance", scope: "all", basis: "evidence", source: "P4-B-04", principle: "P4", freshMonths: 15 },
  { code: "G11", title: "أعضاء مستقلون في المجلس واللجان", severity: "guidance", scope: "family_or_large", basis: "evidence", source: "P4-E-06", principle: "P4" },
  { code: "G12", title: "تقييم سنوي لفاعلية المجلس والناظر", severity: "guidance", scope: "all", basis: "evidence", source: "P4-B-06", principle: "P4", freshMonths: 15 },
  { code: "G13", title: "القرارات الجوهرية توثق المخاطر والمشروعية والاستشارة", severity: "guidance", scope: "all", basis: "auto", source: "P4-C-01 إلى 05", principle: "P4" },
  { code: "G14", title: "تنفيذ القرارات في وقتها ومراجعتها بعد التنفيذ", severity: "guidance", scope: "all", basis: "evidence", source: "P4-D-02/03", principle: "P4", freshMonths: 15 },
  { code: "G15", title: "وجود لجان حين يكون الناظر فرداً", severity: "guidance", scope: "sole_nazir", basis: "evidence", source: "P4-E-07", principle: "P4" },
  { code: "G16", title: "سياسة التعامل مع أصحاب المصلحة", severity: "guidance", scope: "large", basis: "evidence", source: "P5-A-02", principle: "P5" },
  { code: "G17", title: "سياسة تعارض المصالح حتى الدرجة الرابعة مع إقرارات سنوية", severity: "guidance", scope: "all", basis: "evidence", source: "P5-B-01", principle: "P5", freshMonths: 15 },
  { code: "G18", title: "إقرار الموظفين بالاطلاع على السياسات", severity: "guidance", scope: "all", basis: "evidence", source: "P6-A-01", principle: "P6", freshMonths: 15 },
  { code: "G19", title: "مصفوفة صلاحيات معتمدة ومراجعة مع القرارات المحجوزة", severity: "guidance", scope: "all", basis: "evidence", source: "P6-C-01 إلى 04", principle: "P6" },
  { code: "G20", title: "سياسة تعيين التنفيذيين ومكافآتهم وتقييم سنوي بالمؤشرات", severity: "guidance", scope: "all", basis: "evidence", source: "P6-D-01/02", principle: "P6", freshMonths: 15 },
  { code: "G21", title: "سياسة الإبلاغ عن المخالفات ومعالجة الشكاوى", severity: "guidance", scope: "all", basis: "evidence", source: "P6-D-04/05", principle: "P6" },
  { code: "G22", title: "قصر الوصول للبيانات السرية وبيانات المستفيدين حسب الدور", severity: "guidance", scope: "all", basis: "evidence", source: "P7-B-01/02", principle: "P7" },
  { code: "G23", title: "التقرير السنوي يغطي الميزانية والمكافآت والامتثال والمخاطر", severity: "guidance", scope: "all", basis: "evidence", source: "P7-D-02", principle: "P7", freshMonths: 15 },
];

export const PRINCIPLES: Record<string, string> = {
  P1: "شروط الواقف", P2: "استدامة الوقف", P3: "حقوق المستفيدين", P4: "فاعلية النظارة",
  P5: "العدالة في التعامل", P6: "المساءلة", P7: "الإفصاح والشفافية",
};

export const SEVERITY_AR: Record<Severity, string> = { critical: "حرجة", high: "عالية", medium: "متوسطة", guidance: "إرشادية" };
