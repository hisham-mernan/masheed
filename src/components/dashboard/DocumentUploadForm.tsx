"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { saveDocument } from "@/app/actions";
import { createClient } from "@/lib/supabase/client";

const MAX = 10 * 1024 * 1024;
const TYPES = ["application/pdf", "image/jpeg", "image/png", "image/webp", "image/heic"];

export default function DocumentUploadForm({ assets, waqfId }: { assets: { id: string; name: string }[]; waqfId: string | null }) {
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const [fileName, setFileName] = useState("");
  const router = useRouter();

  const inputStyle: React.CSSProperties = {
    padding: "0.65rem",
    borderRadius: "6px",
    border: "1px solid var(--border-color)",
    background: "var(--bg-main)",
    color: "var(--text-main)",
  };

  async function handleSubmit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const form = e.currentTarget;
    const fd = new FormData(form);
    const file = fd.get("file") as File | null;
    fd.delete("file");
    setError("");
    if (file && file.size > 0) {
      if (!waqfId) return setError("اختر وقفاً محدداً من المبدّل أولاً");
      if (file.size > MAX) return setError("حجم الملف يتجاوز 10MB");
      if (!TYPES.includes(file.type)) return setError("الملف يجب أن يكون PDF أو صورة");
      setLoading(true);
      // <waqf>/<random>/<safe name>: the original name is kept on the record
      const safe = file.name.replace(/[^A-Za-z0-9._-]+/g, "_").slice(-80) || "file";
      const path = `${waqfId}/${crypto.randomUUID()}/${safe}`;
      const { error: upErr } = await createClient().storage.from("waqf-docs").upload(path, file, { contentType: file.type });
      if (upErr) {
        setLoading(false);
        return setError("تعذّر رفع الملف");
      }
      fd.set("storage_path", path);
      fd.set("file_name", file.name.slice(0, 200));
      fd.set("file_size", String(file.size));
      fd.set("mime_type", file.type);
    }
    setLoading(true);
    const res = await saveDocument(fd);
    setLoading(false);
    if (res?.error) setError(res.error);
    else {
      form.reset();
      setFileName("");
      router.refresh();
    }
  }

  return (
    <form onSubmit={handleSubmit} className="glass-card" style={{ padding: "1.5rem" }}>
      <h3 style={{ marginTop: 0 }}>أرشفة مستند جديد</h3>
      <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(220px, 1fr))", gap: "1rem" }}>
        <div style={{ display: "flex", flexDirection: "column", gap: "0.4rem" }}>
          <label style={{ fontWeight: 600, fontSize: "0.9rem" }}>عنوان المستند *</label>
          <input name="title" required placeholder="مثال: صك وقف عمارة الخزامى" style={inputStyle} />
        </div>
        <div style={{ display: "flex", flexDirection: "column", gap: "0.4rem" }}>
          <label style={{ fontWeight: 600, fontSize: "0.9rem" }}>نوع المستند</label>
          <select name="doc_type" defaultValue="sukuk" style={inputStyle}>
            <option value="sukuk">صك وقف</option>
            <option value="contract">عقد</option>
            <option value="receipt">إيصال / فاتورة</option>
            <option value="minutes">محضر اجتماع</option>
            <option value="other">أخرى</option>
          </select>
        </div>
        <div style={{ display: "flex", flexDirection: "column", gap: "0.4rem" }}>
          <label style={{ fontWeight: 600, fontSize: "0.9rem" }}>رقم الصك / المرجع</label>
          <input name="reference_no" placeholder="11987453..." style={inputStyle} />
        </div>
        <div style={{ display: "flex", flexDirection: "column", gap: "0.4rem" }}>
          <label style={{ fontWeight: 600, fontSize: "0.9rem" }}>تاريخ المستند</label>
          <input name="doc_date" placeholder="١٤٤٧/٠٥/١٠ هـ" style={inputStyle} />
        </div>
        <div style={{ display: "flex", flexDirection: "column", gap: "0.4rem" }}>
          <label style={{ fontWeight: 600, fontSize: "0.9rem" }}>الأصل المرتبط</label>
          <select name="asset_id" style={inputStyle}>
            <option value="">— بدون —</option>
            {assets.map(a => <option key={a.id} value={a.id}>{a.name}</option>)}
          </select>
        </div>
        <div style={{ display: "flex", flexDirection: "column", gap: "0.4rem" }}>
          <label style={{ fontWeight: 600, fontSize: "0.9rem" }}>ملف المسح (صورة/PDF، حتى 10MB)</label>
          <input
            type="file"
            name="file"
            accept="image/*,application/pdf"
            onChange={(e) => setFileName(e.target.files?.[0]?.name || "")}
            style={inputStyle}
          />
          {fileName && <small style={{ color: "var(--text-muted)" }}>📎 {fileName}</small>}
        </div>
        <div style={{ display: "flex", flexDirection: "column", gap: "0.4rem", gridColumn: "1/-1" }}>
          <label style={{ fontWeight: 600, fontSize: "0.9rem" }}>شروط الواقف / ملاحظات</label>
          <textarea name="conditions_text" rows={2} placeholder="مثال: يصرف ٥٠٪ للفقراء، ٢٥٪ تحبيس، ٢٥٪ صيانة" style={{ ...inputStyle, resize: "vertical" }} />
        </div>
      </div>
      {error && <div style={{ marginTop: "1rem", background: "#FEF2F2", border: "1px solid #FECACA", color: "#DC2626", padding: "0.75rem 1rem", borderRadius: "6px" }}>{error}</div>}
      <div style={{ marginTop: "1rem", display: "flex", justifyContent: "flex-end" }}>
        <button type="submit" className="btn-primary" disabled={loading}>
          {loading ? "جاري الحفظ..." : "حفظ المستند في الأرشيف"}
        </button>
      </div>
    </form>
  );
}
