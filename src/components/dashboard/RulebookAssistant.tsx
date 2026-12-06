"use client";

import { useRef, useState } from "react";
import { s } from "@/components/platform/ui";
import styles from "@/app/(dashboard)/dashboard/compliance/rules/rules.module.css";

type Mode = "explain" | "gaps" | "draft" | "ask";
const MODES: [Mode, string, string][] = [
  ["gaps", "ما الذي ينقصنا", "يرتب القواعد الملزمة غير المستوفاة، الأشد أولاً، مع الخطوة التالية لكل منها."],
  ["explain", "اشرح قاعدة", "ما تطلبه القاعدة، وكيف يفحصها النظام، وأين يقف الوقف منها، وكيف يستوفيها."],
  ["draft", "صياغة مسودة", "مسودة الخطاب أو الإقرار أو القرار الذي يصلح دليلاً للقاعدة، مع فراغات لما لا يعرفه النظام."],
  ["ask", "سؤال", "سؤال عن قواعد الوقف وحوكمته وسجلاته وإيداعاته."],
];

// The Rulebook assistant panel: sends the request to /api/assistant and shows the streamed answer.
export default function RulebookAssistant({ rules, preset }: { rules: { code: string; title: string }[]; preset?: string }) {
  const [mode, setMode] = useState<Mode>(preset ? "explain" : "gaps");
  const [rule, setRule] = useState(preset && rules.some((r) => r.code === preset) ? preset : rules[0]?.code || "");
  const [question, setQuestion] = useState("");
  const [answer, setAnswer] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const abort = useRef<AbortController | null>(null);

  async function run(e: React.FormEvent) {
    e.preventDefault();
    if (busy) { abort.current?.abort(); return; }
    setAnswer(""); setError(""); setBusy(true);
    const ctl = new AbortController();
    abort.current = ctl;
    try {
      const res = await fetch("/api/assistant", {
        method: "POST", headers: { "content-type": "application/json" }, signal: ctl.signal,
        body: JSON.stringify({ mode, rule: mode === "explain" || mode === "draft" ? rule : null, question }),
      });
      if (!res.ok || !res.body) { setError((await res.text()) || "تعذّر الوصول إلى المساعد."); return; }
      const reader = res.body.getReader();
      const dec = new TextDecoder();
      for (;;) {
        const { value, done } = await reader.read();
        if (done) break;
        setAnswer((a) => a + dec.decode(value, { stream: true }));
      }
    } catch (err) {
      if ((err as Error).name !== "AbortError") setError("انقطع الاتصال بالمساعد. حاول مرة أخرى.");
    } finally {
      setBusy(false);
      abort.current = null;
    }
  }

  const needsRule = mode === "explain" || mode === "draft";
  const current = MODES.find((m) => m[0] === mode)!;

  return (
    <form onSubmit={run} className={styles.assistant}>
      <div className={styles.modes} role="tablist" aria-label="نوع الطلب">
        {MODES.map(([m, label]) => (
          <button key={m} type="button" role="tab" aria-selected={mode === m} disabled={busy}
            className={`${styles.mode} ${mode === m ? styles.modeOn : ""}`} onClick={() => setMode(m)}>{label}</button>
        ))}
      </div>
      <p className={styles.note}>{current[2]}</p>

      {needsRule && (
        <div className={s.field}>
          <label htmlFor="as-rule">القاعدة</label>
          <select id="as-rule" className={s.input} value={rule} onChange={(e) => setRule(e.target.value)} disabled={busy}>
            {rules.map((r) => <option key={r.code} value={r.code}>{r.code} — {r.title}</option>)}
          </select>
        </div>
      )}
      <div className={s.field}>
        <label htmlFor="as-q">{mode === "ask" ? "سؤالك" : <>تفاصيل إضافية <small>اختياري</small></>}</label>
        <textarea id="as-q" className={s.input} rows={mode === "ask" ? 3 : 2} maxLength={1200} value={question} disabled={busy}
          onChange={(e) => setQuestion(e.target.value)}
          placeholder={mode === "ask" ? "مثال: هل يلزمنا مراجع خارجي إذا كان الوقف صغيراً؟" : mode === "draft" ? "مثال: الخطاب موجه إلى الهيئة، والمراجع هو …" : ""} />
      </div>
      <div className={styles.assistantBar}>
        <button className={`${s.btn} ${busy ? s.btnGhost : ""}`} disabled={!busy && mode === "ask" && question.trim().length < 3}>
          {busy ? "إيقاف" : "اسأل المساعد"}
        </button>
        <span className={styles.muted}>يُجيب من القواعد وحالة الوقف في مشيد. تقييم ذاتي وليس رأياً نظامياً، والمسودة تُراجع قبل إرسالها.</span>
      </div>

      {error && <div className={`${s.alert} ${s.alertErr}`} role="alert">{error}</div>}
      {(answer || busy) && (
        <div className={styles.answer} aria-live="polite" aria-busy={busy}>
          {answer || <span className={styles.muted}>يقرأ حالة الوقف ويكتب الرد…</span>}
        </div>
      )}
      {answer && !busy && (
        <button type="button" className={`${s.btn} ${s.btnGhost} ${s.btnSm}`} style={{ alignSelf: "flex-start" }} onClick={() => navigator.clipboard?.writeText(answer)}>نسخ الرد</button>
      )}
    </form>
  );
}
