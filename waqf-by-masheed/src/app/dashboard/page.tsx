import type { Metadata } from "next";
import Link from "next/link";
import { redirect } from "next/navigation";
import { createServerSupabaseClient } from "@/lib/supabase-server";
import { getListings } from "@/lib/listings";
import { WbPageHead, WqShell } from "@/components/site/parts";
import { SYSTEM_URL } from "@/components/site/data";
import { signOut } from "@/lib/auth-actions";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "اهتماماتي | وقف مَشيد" };

const STATUS: Record<string, string> = { new: "قيد المراجعة", contacted: "تواصل معك الفريق", closed: "مُغلق" };
const fmt = (n: number | null) => (n ? Math.round(n).toLocaleString("en-US") : "—");

// An investor's own registered interests (migration 30 links them to the login).
// Nothing is bought or held here: the page lists interests and their follow-up status only.
export default async function MyInterestsPage() {
  const supabase = await createServerSupabaseClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) redirect("/auth/login");

  const [{ data: profile }, { data: interests }, listings] = await Promise.all([
    supabase.from("profiles").select("full_name, waqf_id, is_investor").eq("id", user.id).maybeSingle(),
    supabase.from("investment_interests").select("id, listing_id, listing_title, amount, status, created_at").order("created_at", { ascending: false }),
    getListings(),
  ]);
  const shown = new Set(listings.map((l) => l.id));

  return (
    <WqShell openCount={listings.length}>
      <WbPageHead crumbs={[[null, "اهتماماتي"]]} title={`أهلاً ${profile?.full_name || ""}`.trim()}
        lead="الفرص التي سجّلت اهتمامك بها وحالة متابعة كل منها. لا يُدفع أي مال على المنصة، ولا تُحفظ فيها حصص أو أرصدة." />
      <section className="wb-page">
        <div className="wb-wrap" style={{ display: "flex", flexDirection: "column", gap: 20 }}>
          {profile?.waqf_id && (
            <div className="wb-panel">
              <p className="wb-p" style={{ margin: 0 }}>حسابك مرتبط بوقف في نظام مَشيد. لإدارة الوقف أو طلب إدراج فرصة، ادخل إلى <a href={SYSTEM_URL + "/dashboard"} style={{ color: "var(--color-primary, #8561AD)", fontWeight: 700 }}>نظام مَشيد</a>.</p>
            </div>
          )}
          <div className="wb-panel">
            <h2 className="wb-h3 wb-panel__title">اهتماماتك ({(interests || []).length})</h2>
            {(interests || []).length ? (
              <div className="wb-rows">
                {(interests || []).map((i) => (
                  <div key={i.id}>
                    <span>
                      {i.listing_id && shown.has(i.listing_id)
                        ? <Link href={`/opportunities/${i.listing_id}`} style={{ fontWeight: 700, color: "inherit" }}>{i.listing_title || "فرصة وقفية"}</Link>
                        : <b>{i.listing_title || "الفرص القادمة"}</b>}
                      <small style={{ display: "block", color: "var(--color-ink-3)" }}>{new Date(i.created_at).toLocaleDateString("ar-SA-u-nu-latn")}{i.amount ? ` · قيمة تقريبية ${fmt(Number(i.amount))} ر.س` : ""}</small>
                    </span>
                    <b>{STATUS[i.status] || i.status}</b>
                  </div>
                ))}
              </div>
            ) : (
              <p className="wb-p" style={{ margin: 0 }}>لم تسجّل اهتمامك بأي فرصة بعد. <Link href="/opportunities" style={{ color: "var(--color-primary, #8561AD)", fontWeight: 700 }}>تصفّح الفرص</Link>.</p>
            )}
          </div>
          <form action={signOut}><button className="wb-btn wb-btn--ghost wb-btn--sm" type="submit">تسجيل الخروج</button></form>
        </div>
      </section>
    </WqShell>
  );
}
