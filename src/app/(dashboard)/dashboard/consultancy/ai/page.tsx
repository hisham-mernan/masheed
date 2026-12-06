import Link from "next/link";
import AssistantChat from "@/components/dashboard/AssistantChat";
import styles from "../../assets/assets.module.css";

export default function AIConsultancyPage() {
  return (
    <div className="fade-in">
      <div className={styles.header}>
        <div className={styles.titleInfo}>
          <h1>مساعد بيانات الوقف</h1>
          <p>ملخصات جاهزة محسوبة من بيانات وقفك عن ستة مواضيع: الزكاة، الريع، الصيانة، الطرح، الحوكمة، والتقارير. لأسئلة القواعد والامتثال وصياغة المسودات استخدم <Link href="/dashboard/compliance/rules#assistant">مساعد القواعد</Link> في مؤشر الامتثال.</p>
        </div>
      </div>
      <AssistantChat />
    </div>
  );
}
