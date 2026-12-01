"use client";

import { useActionState, useState } from "react";
import { saveConditionLog } from "@/lib/waqf-profile-actions";
import type { FormState } from "@/lib/platform-actions";
import { s } from "@/components/platform/ui";

type Condition = { id: string; clause_no: number; text: string };
type Entry = { condition_id: string; applied: boolean; reason: string | null; amendment_id: string | null };
type Amendment = { id: string; label: string };

const initial: FormState = { status: "idle" };

// The yearly record of whether each founder's condition was applied, and why not when it wasn't
export default function ConditionLogForm({ year, conditions, entries, amendments }: { year: number; conditions: Condition[]; entries: Entry[]; amendments: Amendment[] }) {
  const [state, action, pending] = useActionState(saveConditionLog, initial);
  const [choice, setChoice] = useState<Record<string, string>>(() =>
    Object.fromEntries(entries.map((e) => [e.condition_id, e.applied ? "yes" : "no"])));

  return (
    <form action={action} className={s.form}>
      <input type="hidden" name="fiscal_year" value={year} />
      {conditions.map((c) => {
        const e = entries.find((x) => x.condition_id === c.id);
        const v = choice[c.id] || "";
        return (
          <fieldset key={c.id} className={s.panel} style={{ padding: "1rem", margin: 0, display: "flex", flexDirection: "column", gap: "0.6rem" }}>
            <legend className={s.label} style={{ padding: "0 0.25rem" }}>البند {c.clause_no}</legend>
            <p className={s.hint} style={{ color: "var(--color-ink-2)" }}>{c.text}</p>
            <div style={{ display: "flex", gap: "1.25rem", flexWrap: "wrap" }}>
              <label className={s.check}><input type="radio" name={`applied_${c.id}`} value="yes" checked={v === "yes"} onChange={() => setChoice({ ...choice, [c.id]: "yes" })} /> طُبّق</label>
              <label className={s.check}><input type="radio" name={`applied_${c.id}`} value="no" checked={v === "no"} onChange={() => setChoice({ ...choice, [c.id]: "no" })} /> لم يُطبّق</label>
            </div>
            {v === "no" && (
              <div className={s.row}>
                <div className={s.field}>
                  <label htmlFor={`reason_${c.id}`}>سبب عدم التطبيق</label>
                  <textarea id={`reason_${c.id}`} name={`reason_${c.id}`} className={s.input} rows={2} defaultValue={e?.reason || ""} required />
                </div>
                <div className={s.field}>
                  <label htmlFor={`amendment_${c.id}`}>القرار المستند إليه<small>إذن محكمة أو تفسير الواقف</small></label>
                  <select id={`amendment_${c.id}`} name={`amendment_${c.id}`} className={s.input} defaultValue={e?.amendment_id || ""}>
                    <option value="">— لا يوجد —</option>
                    {amendments.map((a) => <option key={a.id} value={a.id}>{a.label}</option>)}
                  </select>
                </div>
              </div>
            )}
          </fieldset>
        );
      })}
      {state.message && <div className={`${s.alert} ${state.status === "ok" ? s.alertOk : s.alertErr}`} role={state.status === "ok" ? "status" : "alert"}>{state.message}</div>}
      <button className={s.btn} disabled={pending}>{pending ? "جارٍ الحفظ…" : `حفظ سجل ${year}`}</button>
    </form>
  );
}
