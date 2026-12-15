"use client";

import { useFormStatus } from "react-dom";

// A submit button for server-rendered forms: disables itself and says so while the form is sending,
// so a click is acknowledged at once and can't be sent twice.
export default function SubmitButton({ children, pendingText = "جارٍ الإرسال…", className, style }: {
  children: React.ReactNode;
  pendingText?: string;
  className?: string;
  style?: React.CSSProperties;
}) {
  const { pending } = useFormStatus();
  return (
    <button type="submit" className={className} style={style} disabled={pending} aria-busy={pending}>
      {pending ? pendingText : children}
    </button>
  );
}
