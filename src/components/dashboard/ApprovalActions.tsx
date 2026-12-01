"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { decideApproval, executeApproval } from "@/app/actions";

const today = () => new Date(Date.now() + 3 * 3600_000).toISOString().slice(0, 10);

export default function ApprovalActions({
  requestId,
  status,
  isMine,
  canWrite,
  type,
}: {
  requestId: string;
  status: string;
  isMine: boolean;
  canWrite: boolean;
  type?: string;
}) {
  const [loading, setLoading] = useState(false);
  const [ref, setRef] = useState("");
  const [date, setDate] = useState(today);
  const [error, setError] = useState("");
  const router = useRouter();

  if (!canWrite) return <span style={{ color: "var(--text-muted)", fontSize: "0.8rem" }}>—</span>;

  async function decide(decision: "approved" | "rejected") {
    const note = decision === "rejected" ? prompt("سبب الرفض (اختياري):") : null;
    if (decision === "rejected" && note === null) return;
    setLoading(true);
    const res = await decideApproval(requestId, decision, note || undefined);
    setLoading(false);
    if (res?.error) alert("خطأ: " + res.error);
    else router.refresh();
  }

  async function execute() {
    setError("");
    if (type === "settle_wallets") {
      if (ref.trim().length < 2) return setError("اكتب رقم الحوالة البنكية");
      if (!date || date > today()) return setError("تاريخ الحوالة غير صحيح");
    } else if (!confirm("تنفيذ هذا الطلب المعتمد الآن؟")) return;
    setLoading(true);
    const res = await executeApproval(requestId, type === "settle_wallets" ? { ref: ref.trim(), date } : undefined);
    setLoading(false);
    if (res?.error) setError(res.error);
    else router.refresh();
  }

  if (status === "pending") {
    if (isMine) {
      return <span style={{ color: "#F59E0B", fontSize: "0.8rem" }}>بانتظار اعتماد شخص آخر</span>;
    }
    return (
      <div style={{ display: "flex", gap: "0.4rem" }}>
        <button onClick={() => decide("approved")} disabled={loading} className="btn-primary" style={{ padding: "0.3rem 0.8rem", fontSize: "0.8rem" }}>
          اعتماد ✓
        </button>
        <button onClick={() => decide("rejected")} disabled={loading} className="btn-outline" style={{ padding: "0.3rem 0.8rem", fontSize: "0.8rem", color: "#EF4444", borderColor: "#EF4444" }}>
          رفض ✗
        </button>
      </div>
    );
  }

  if (status === "approved") {
    const input: React.CSSProperties = { padding: "0.35rem 0.5rem", borderRadius: 6, border: "1px solid var(--border-color)", fontSize: "0.8rem", width: "100%" };
    return (
      <div style={{ display: "flex", flexDirection: "column", gap: "0.35rem", minWidth: 200 }}>
        {type === "settle_wallets" && (
          <>
            <small style={{ color: "var(--text-muted)" }}>بعد تنفيذ الحوالة في البنك:</small>
            <input aria-label="رقم الحوالة البنكية" placeholder="رقم الحوالة البنكية" value={ref} onChange={(e) => setRef(e.target.value)} dir="ltr" style={input} />
            <input aria-label="تاريخ الحوالة" type="date" value={date} max={today()} onChange={(e) => setDate(e.target.value)} style={input} />
          </>
        )}
        <button onClick={execute} disabled={loading} className="btn-primary" style={{ padding: "0.3rem 0.8rem", fontSize: "0.8rem", background: "#10B981" }}>
          {loading ? "جاري التنفيذ..." : type === "settle_wallets" ? "تسجيل الصرف ▶" : "تنفيذ ▶"}
        </button>
        {error && <span role="alert" style={{ color: "#DC2626", fontSize: "0.75rem" }}>{error}</span>}
      </div>
    );
  }

  return <span style={{ color: "var(--text-muted)", fontSize: "0.8rem" }}>—</span>;
}
