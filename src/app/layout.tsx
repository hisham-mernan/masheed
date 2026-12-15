import { IBM_Plex_Sans_Arabic } from 'next/font/google';
import "./globals.css";

// IBM Plex Sans Arabic: the typeface of the Saudi government's unified design system (DGA),
// formal and clear in tables and forms. Its Latin glyphs cover English text and numbers.
const plexArabic = IBM_Plex_Sans_Arabic({
  subsets: ['arabic', 'latin'],
  weight: ['300', '400', '500', '600', '700'],
  variable: '--font-plex-arabic',
  display: 'swap'
});

export const metadata = {
  title: "مَشيد | المنظومة الرقمية المتكاملة لتمكين وتطوير الأوقاف",
  description: "منظومة رقمية متكاملة لإدارة الأوقاف وتطويرها: نظام مَشيد لإدارة الجهة الوقفية، ووقف مَشيد لعرض الفرص الاستثمارية.",
  keywords: ["Masheed", "Awqaf", "Saudi Vision 2030", "Endowment ERP", "GAW", "Saudi Arabia"],
};

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  // In a real app, this would be determined by a language context or cookie
  const locale = "ar"; 
  const dir = locale === "ar" ? "rtl" : "ltr";

  return (
    <html lang={locale} dir={dir} className={plexArabic.variable}>
      <body className="fade-in">
        {children}
      </body>
    </html>
  );
}
