"use client";

import { useActionState } from "react";
import { joinPortal } from "@/lib/portal-actions";
import type { FormState } from "@/lib/platform-actions";
import { FieldError, s } from "@/components/platform/ui";

const initial: FormState = { status: "idle" };

export default function JoinForm({ code }: { code: string }) {
  const [state, run, pending] = useActionState(joinPortal, initial);
  if (state.status === "ok") return <div className={`${s.alert} ${s.alertOk}`} role="status">{state.message}</div>;
  const e = state.errors || {};
  return (
    <form action={run} className={s.form} noValidate>
      <input type="hidden" name="code" value={code} />
      <div className={s.field}>
        <label htmlFor="j-name">الاسم</label>
        <input id="j-name" name="name" className={s.input} autoComplete="name" defaultValue={state.values?.name} aria-describedby={e.name ? "j-name-err" : undefined} />
        <FieldError id="j-name" msg={e.name} />
      </div>
      <div className={s.field}>
        <label htmlFor="j-email">البريد الإلكتروني <small>(الذي وصلته الدعوة)</small></label>
        <input id="j-email" name="email" type="email" dir="ltr" className={s.input} autoComplete="email" defaultValue={state.values?.email} aria-describedby={e.email ? "j-email-err" : undefined} />
        <FieldError id="j-email" msg={e.email} />
      </div>
      <div className={s.field}>
        <label htmlFor="j-password">كلمة المرور <small>(8 أحرف على الأقل)</small></label>
        <input id="j-password" name="password" type="password" dir="ltr" className={s.input} autoComplete="new-password" aria-describedby={e.password ? "j-password-err" : undefined} />
        <FieldError id="j-password" msg={e.password} />
      </div>
      {state.message && <div className={`${s.alert} ${s.alertErr}`} role="alert">{state.message}</div>}
      <button className={`${s.btn} ${s.btnBlock}`} disabled={pending}>{pending ? "جارٍ الإنشاء…" : "إنشاء الدخول"}</button>
    </form>
  );
}
