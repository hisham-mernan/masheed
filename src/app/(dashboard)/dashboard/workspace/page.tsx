import { createClient, getUser } from "@/lib/supabase/server";
import Link from "next/link";
import { getWaqfScope, scopeQuery } from "@/lib/waqf-scope";
import styles from "../assets/assets.module.css";

type Item = { id: string; text: string; sub?: string };

// What needs this person's action, by role. Items a person created themselves and can't
// approve (maker-checker) are left out; counts are the true totals, lists show the first 5.
export default async function WorkspacePage() {
  const supabase = await createClient();
  const { data: authData } = await getUser(supabase);
  const user = authData.user;
  const { data: profile } = await supabase.from("profiles").select("full_name, role, is_platform_admin").eq("id", user?.id).single();
  const scope = profile?.is_platform_admin ? await getWaqfScope() : null;
  const role = profile?.is_platform_admin ? "admin" : profile?.role || "viewer";
  const staff = role === "admin" || role === "supervisor";
  const me = user?.id || "";
  const today = new Date(Date.now() + 3 * 3600_000).toISOString().slice(0, 10);
  const none = Promise.resolve({ data: [] as never[], count: 0 });

  const [approvals, decisions, tasks, deadlines, requests, findings] = await Promise.all([
    staff ? scopeQuery(supabase.from("approval_requests").select("id, type, amount, created_at", { count: "exact" }).eq("status", "pending").neq("created_by", me), scope).order("created_at", { ascending: false }).limit(5) : none,
    staff ? scopeQuery(supabase.from("decisions").select("id, title, created_at", { count: "exact" }).eq("status", "pending").neq("created_by", me), scope).order("created_at", { ascending: false }).limit(5) : none,
    staff ? scopeQuery(supabase.from("maintenance_tasks").select("id, title, due_date", { count: "exact" }).eq("status", "open"), scope).order("due_date", { ascending: true, nullsFirst: false }).limit(5) : none,
    role === "admin" ? scopeQuery(supabase.from("gaw_deadlines").select("id, title, due_date", { count: "exact" }).eq("status", "open"), scope).order("due_date").limit(5) : none,
    staff ? scopeQuery(supabase.from("beneficiary_requests").select("id, subject, due_date", { count: "exact" }).eq("status", "open"), scope).order("due_date").limit(5) : none,
    // Findings: management answers open ones raised by someone else; the auditor closes answered ones
    staff ? scopeQuery(supabase.from("audit_findings").select("id, title, due_date", { count: "exact" }).eq("status", "open").neq("created_by", me), scope).order("created_at").limit(5)
      : role === "auditor" ? scopeQuery(supabase.from("audit_findings").select("id, title, due_date", { count: "exact" }).eq("status", "responded"), scope).order("created_at").limit(5) : none,
  ]);

  const late = (d?: string | null) => (d && d < today ? " · متأخر" : "");
  const cards: { title: string; icon: string; href: string; count: number; items: Item[]; empty: string }[] = [];
  if (staff) {
    cards.push({ title: "اعتمادات بانتظارك", icon: "✅", href: "/dashboard/approvals", count: approvals.count ?? 0, empty: "لا اعتمادات تنتظرك ✓",
      items: (approvals.data || []).map((a: { id: string; type: string; amount: number | null; created_at: string }) => ({ id: a.id, text: a.type === "distribute_yield" ? `توزيع ريع ${Number(a.amount).toLocaleString()} ر.س` : "تسوية محافظ", sub: new Date(a.created_at).toLocaleDateString("ar-SA") })) });
    cards.push({ title: "قرارات بانتظار البت", icon: "⚖️", href: "/dashboard/governance", count: decisions.count ?? 0, empty: "لا قرارات تنتظرك ✓",
      items: (decisions.data || []).map((d: { id: string; title: string; created_at: string }) => ({ id: d.id, text: d.title, sub: new Date(d.created_at).toLocaleDateString("ar-SA") })) });
  }
  if (role === "admin") {
    cards.push({ title: "مواعيد الهيئة المفتوحة", icon: "🏛️", href: "/dashboard/deadlines", count: deadlines.count ?? 0, empty: "لا مواعيد مفتوحة ✓",
      items: (deadlines.data || []).map((d: { id: string; title: string; due_date: string }) => ({ id: d.id, text: d.title, sub: `آخر موعد ${d.due_date}${late(d.due_date)}` })) });
  }
  if (staff) {
    cards.push({ title: "طلبات المستفيدين", icon: "💬", href: "/dashboard/beneficiary/requests", count: requests.count ?? 0, empty: "لا طلبات مفتوحة ✓",
      items: (requests.data || []).map((r: { id: string; subject: string; due_date: string }) => ({ id: r.id, text: r.subject, sub: `الرد قبل ${r.due_date}${late(r.due_date)}` })) });
  }
  if (staff || role === "auditor") {
    cards.push({ title: role === "auditor" ? "ملاحظات رُد عليها، بانتظار إقفالك" : "ملاحظات مراجعة تنتظر ردك", icon: "🔍", href: "/dashboard/compliance/findings", count: findings.count ?? 0, empty: "لا ملاحظات تنتظرك ✓",
      items: (findings.data || []).map((f: { id: string; title: string; due_date: string | null }) => ({ id: f.id, text: f.title, sub: f.due_date ? `الرد قبل ${f.due_date}${late(f.due_date)}` : undefined })) });
  }
  if (staff) {
    cards.push({ title: "مهام الصيانة المفتوحة", icon: "🛠️", href: "/dashboard/tasks", count: tasks.count ?? 0, empty: "لا مهام مفتوحة ✓",
      items: (tasks.data || []).map((t: { id: string; title: string; due_date: string | null }) => ({ id: t.id, text: t.title, sub: t.due_date ? `الاستحقاق ${t.due_date}${late(t.due_date)}` : "بدون استحقاق" })) });
  }

  const firstName = profile?.full_name ? profile.full_name.split(" ")[0] : "مستخدم";
  const totalPending = cards.reduce((sum, c) => sum + c.count, 0);

  return (
    <div className="fade-in">
      <div className={styles.header}>
        <div className={styles.titleInfo}>
          <h1>مساحة العمل — مرحباً {firstName}</h1>
          <p>{cards.length ? `ما يحتاج تدخلك أنت الآن: ${totalPending > 0 ? `${totalPending.toLocaleString("ar-SA")} عنصر` : "لا شيء معلق ✓"}.` : "صلاحيتك للاطلاع فقط، فلا عناصر تنتظر إجراءك."}</p>
        </div>
      </div>

      <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(300px, 1fr))", gap: "1.25rem", marginTop: "1.5rem" }}>
        {cards.map((c) => (
          <div key={c.title} className="glass-card" style={{ padding: "1.5rem" }}>
            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: "1rem" }}>
              <h3 style={{ fontSize: "0.95rem", fontWeight: 700 }}>{c.icon} {c.title}</h3>
              <span style={{ background: c.count > 0 ? "#F0E7FF" : "#F1F5F9", color: c.count > 0 ? "#8561AD" : "#94A3B8", borderRadius: "12px", padding: "0.1rem 0.6rem", fontSize: "0.78rem", fontWeight: 700 }}>{c.count.toLocaleString("ar-SA")}</span>
            </div>
            <div style={{ display: "flex", flexDirection: "column", gap: "0.5rem" }}>
              {c.items.length ? c.items.map((i) => (
                <div key={i.id} style={{ padding: "0.6rem 0.75rem", background: "#F8FAFC", borderRadius: "8px", border: "1px solid #E2E8F0", fontSize: "0.83rem" }}>
                  <strong>{i.text}</strong>
                  {i.sub && <div style={{ fontSize: "0.72rem", color: i.sub.includes("متأخر") ? "#DC2626" : "var(--text-muted)", marginTop: "0.15rem" }}>{i.sub}</div>}
                </div>
              )) : <div style={{ padding: "0.6rem 0.75rem", background: "#F8FAFC", borderRadius: "8px", border: "1px solid #E2E8F0", fontSize: "0.83rem" }}>{c.empty}</div>}
              {c.count > c.items.length && <div style={{ fontSize: "0.75rem", color: "var(--text-muted)" }}>و{(c.count - c.items.length).toLocaleString("ar-SA")} غيرها</div>}
            </div>
            <Link href={c.href} style={{ display: "block", marginTop: "1rem", fontSize: "0.8rem", color: "#8561AD", fontWeight: 700, textDecoration: "none" }}>فتح الصفحة ←</Link>
          </div>
        ))}
      </div>
    </div>
  );
}
