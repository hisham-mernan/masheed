import Link from "next/link";
import JoinForm from "@/components/portal/JoinForm";
import styles from "../portal.module.css";

export const metadata = { title: "بوابة المستفيد | مَشيد" };

export default async function JoinPortalPage({ searchParams }: { searchParams: Promise<{ code?: string }> }) {
  const { code = "" } = await searchParams;
  const valid = /^[0-9a-f]{64}$/.test(code);
  return (
    <main className={styles.join}>
      <div className={styles.joinCard}>
        <img src="/brand/masheed-lockup.svg" alt="مَشيد" />
        <h1>بوابة المستفيد</h1>
        <p>دعتك إدارة الوقف لمتابعة استحقاقك وتوزيعاتك، وإرسال استفساراتك وطلباتك. أنشئ دخولك بالبريد الذي وصلته الدعوة.</p>
        {valid ? <JoinForm code={code} /> : <p role="alert">رابط الدعوة غير صحيح أو ناقص. اطلب رابطاً جديداً من إدارة الوقف.</p>}
        <p style={{ marginTop: "1rem", marginBottom: 0, fontSize: "0.9rem" }}>لديك دخول؟ <Link href="/login">سجّل الدخول</Link></p>
      </div>
    </main>
  );
}
