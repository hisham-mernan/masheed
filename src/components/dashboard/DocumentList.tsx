"use client";

import { useRouter } from "next/navigation";
import { getDocumentFile, setDocumentArchived } from "@/app/actions";

const TYPE_AR: Record<string, string> = { sukuk: "صك وقف", contract: "عقد", receipt: "إيصال", minutes: "محضر اجتماع", other: "أخرى" };

export default function DocumentList({ documents, isAdmin }: { documents: any[]; isAdmin: boolean }) {
  const router = useRouter();

  async function handleArchive(doc: any) {
    const reason = prompt(`سبب أرشفة "${doc.title}" (يبقى المستند محفوظاً ويمكن استرجاعه):`);
    if (reason === null) return;
    const res = await setDocumentArchived(doc.id, true, reason);
    if (res?.error) alert("خطأ: " + res.error);
    else router.refresh();
  }

  async function handleRestore(doc: any) {
    const res = await setDocumentArchived(doc.id, false);
    if (res?.error) alert("خطأ: " + res.error);
    else router.refresh();
  }

  async function openFile(doc: any) {
    // Open the tab first so the browser does not block it as a pop-up
    const win = window.open("", "_blank");
    const res = await getDocumentFile(doc.id);
    if ("error" in res) { win?.close(); alert(res.error); return; }
    if (res.url) { if (win) win.location.href = res.url; return; }
    const [head, b64] = String(res.data).split(",", 2);
    const type = head.match(/^data:([^;]+)/)?.[1] || "application/octet-stream";
    const bytes = Uint8Array.from(atob(b64 || ""), (c) => c.charCodeAt(0));
    const url = URL.createObjectURL(new Blob([bytes], { type }));
    if (win) win.location.href = url;
    setTimeout(() => URL.revokeObjectURL(url), 60_000);
  }

  if (!documents.length) {
    return (
      <div className="glass-card" style={{ padding: "3rem", textAlign: "center", color: "var(--text-muted)" }}>
        الأرشيف فارغ — ارفع أول صك أو مستند من النموذج أعلاه.
      </div>
    );
  }

  return (
    <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fill, minmax(300px, 1fr))", gap: "1rem" }}>
      {documents.map((doc) => (
        <div key={doc.id} className="glass-card" style={{ padding: "1.25rem" }}>
          <div style={{ display: "flex", justifyContent: "space-between", alignItems: "start", marginBottom: "0.5rem" }}>
            <strong>{doc.title}</strong>
            <span style={{ fontSize: "0.75rem", background: "#8561AD20", color: "#8561AD", padding: "0.2rem 0.5rem", borderRadius: "4px" }}>
              {TYPE_AR[doc.doc_type] || doc.doc_type}
            </span>
          </div>
          {doc.reference_no && <div style={{ fontSize: "0.85rem", color: "var(--text-muted)" }}>رقم المرجع: {doc.reference_no}</div>}
          {doc.doc_date && <div style={{ fontSize: "0.85rem", color: "var(--text-muted)" }}>التاريخ: {doc.doc_date}</div>}
          {doc.asset_name && <div style={{ fontSize: "0.85rem", color: "var(--text-muted)" }}>الأصل: {doc.asset_name}</div>}
          {doc.conditions_text && (
            <div style={{ fontSize: "0.85rem", marginTop: "0.5rem", padding: "0.5rem", background: "rgba(133,97,173,0.06)", borderRadius: "6px" }}>
              {doc.conditions_text}
            </div>
          )}
          <div style={{ fontSize: "0.75rem", color: "#999", marginTop: "0.75rem" }}>
            رفعه {doc.uploaded_by} · {new Date(doc.created_at).toLocaleDateString("ar-SA")}
          </div>
          {doc.status === "archived" && (
            <div style={{ fontSize: "0.78rem", color: "#B45309", marginTop: "0.35rem" }}>
              مؤرشف{doc.archived_at ? ` في ${new Date(doc.archived_at).toLocaleDateString("ar-SA")}` : ""}: {doc.archive_reason}
            </div>
          )}
          <div style={{ display: "flex", gap: "0.5rem", marginTop: "0.75rem" }}>
            {doc.has_file && (
              <button className="btn-outline" style={{ fontSize: "0.8rem", padding: "0.3rem 0.7rem" }} onClick={() => openFile(doc)}>
                👁️ عرض الملف ({doc.file_name})
              </button>
            )}
            {isAdmin && doc.status !== "archived" && (
              <button className="btn-outline" style={{ fontSize: "0.8rem", padding: "0.3rem 0.7rem", color: "#B45309" }} onClick={() => handleArchive(doc)}>
                أرشفة
              </button>
            )}
            {isAdmin && doc.status === "archived" && (
              <button className="btn-outline" style={{ fontSize: "0.8rem", padding: "0.3rem 0.7rem" }} onClick={() => handleRestore(doc)}>
                استرجاع
              </button>
            )}
          </div>
        </div>
      ))}
    </div>
  );
}
