"use client";

import React from "react";

// A nested row (e.g. { assets: { name } }) exports its name, not "[object Object]"
const cell = (v: unknown): string => {
  if (v === null || v === undefined) return "";
  if (typeof v === "object") {
    const o = v as Record<string, unknown>;
    return String(o.name ?? o.full_name ?? o.title ?? JSON.stringify(v));
  }
  return String(v);
};

export default function ExportButton({ data, filename, className }: { data: Record<string, unknown>[], filename: string, className?: string }) {
  const handleExport = () => {
    if (!data || data.length === 0) {
      alert("لا توجد بيانات للتصدير");
      return;
    }

    const keys = Object.keys(data[0]);
    const quote = (s: string) => `"${s.replace(/"/g, '""')}"`;
    const csv = "\uFEFF" + [keys.map(quote).join(","), ...data.map((row) => keys.map((k) => quote(cell(row[k]))).join(","))].join("\n");

    const url = URL.createObjectURL(new Blob([csv], { type: "text/csv;charset=utf-8" }));
    const link = document.createElement("a");
    link.href = url;
    link.download = `${filename}.csv`;
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    URL.revokeObjectURL(url);
  };

  return (
    <button onClick={handleExport} className={className}>
      تصدير البيانات (CSV)
    </button>
  );
}
