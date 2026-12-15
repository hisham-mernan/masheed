import { createClient, getUser } from "@/lib/supabase/server";
import DocumentUploadForm from "@/components/dashboard/DocumentUploadForm";
import DocumentList from "@/components/dashboard/DocumentList";
import { getWaqfScope, scopeQuery } from "@/lib/waqf-scope";

export default async function DocumentsPage({ searchParams }: { searchParams: Promise<{ archived?: string }> }) {
  const showArchived = (await searchParams).archived === "1";
  const supabase = await createClient();
  const { data: { user } } = await getUser(supabase);
  const { data: profile } = await supabase.from("profiles").select("role, waqf_id, is_platform_admin").eq("id", user?.id).single();
  const canWrite = ["admin", "supervisor"].includes(profile?.role || "");
  const isAdmin = profile?.role === "admin" || !!profile?.is_platform_admin;
  const scope = profile?.is_platform_admin ? await getWaqfScope() : null;

  const [{ data: documents }, { data: assets }] = await Promise.all([
    scopeQuery(
      supabase
        .from("documents")
        .select("id, doc_type, title, reference_no, doc_date, conditions_text, file_name, storage_path, status, archived_at, archive_reason, created_at, profiles!documents_uploaded_by_fkey(full_name), assets(name)")
        .eq("status", showArchived ? "archived" : "active"),
      scope
    ).order("created_at", { ascending: false }),
    scopeQuery(supabase.from("assets").select("id, name"), scope),
  ]);

  const serialized = (documents || []).map((d) => ({
    id: d.id,
    doc_type: d.doc_type,
    title: d.title,
    reference_no: d.reference_no,
    doc_date: d.doc_date,
    conditions_text: d.conditions_text,
    file_name: d.file_name,
    has_file: !!d.file_name,
    status: d.status,
    archived_at: d.archived_at,
    archive_reason: d.archive_reason,
    created_at: d.created_at,
    uploaded_by: (d.profiles as any)?.full_name || "—",
    asset_name: (d.assets as any)?.name || null,
  }));

  return (
    <div className="fade-in">
      <div style={{ marginBottom: "2rem" }}>
        <h1 style={{ fontSize: "1.75rem", marginBottom: "0.5rem", color: "var(--text-main)" }}>المؤرشف الرقمي للصكوك والمستندات</h1>
        <p style={{ color: "var(--text-muted)" }}>رفع الصكوك الورقية وتوثيق بياناتها — يتم الحفظ الفعلي في قاعدة البيانات مع توثيق من قام بالرفع.</p>
      </div>

      {canWrite && !showArchived && <DocumentUploadForm assets={assets || []} waqfId={scope && scope !== "all" ? scope : profile?.waqf_id || null} />}

      <div style={{ marginTop: "2rem" }}>
        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: "1rem", flexWrap: "wrap", marginBottom: "1rem" }}>
          <h2 style={{ fontSize: "1.25rem", margin: 0, color: "var(--text-main)" }}>{showArchived ? "المستندات المؤرشفة" : "الأرشيف"} ({serialized.length.toLocaleString("ar-SA")})</h2>
          <a href={showArchived ? "/dashboard/ocr" : "/dashboard/ocr?archived=1"} style={{ fontSize: "0.9rem", color: "#8561AD" }}>{showArchived ? "← المستندات السارية" : "المستندات المؤرشفة"}</a>
        </div>
        <p style={{ color: "var(--text-muted)", fontSize: "0.85rem", marginTop: 0 }}>لا يُحذف مستند: يُؤرشف بسبب ويبقى قابلاً للاسترجاع، وتُحفظ الملفات في مخزن خاص بالوقف (القاعدة R22).</p>
        <DocumentList documents={serialized} isAdmin={isAdmin} />
      </div>
    </div>
  );
}
