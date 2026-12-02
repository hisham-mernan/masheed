import { createAdminClient } from "@/lib/supabase/admin";
import type { evaluate } from "./evaluate";

type Scores = NonNullable<ReturnType<typeof evaluate>>;

// Save today's scores for the waqf (one row per day; a later view the same day replaces it).
// Written with the secret key so the figures come from the server's own evaluation, never
// from the browser. Best-effort: a failure never blocks the page.
export async function saveSnapshot(waqfId: string, c: Scores, nowMs: number) {
  if (!process.env.SUPABASE_SECRET_KEY && !process.env.SUPABASE_SERVICE_ROLE_KEY) return;
  try {
    const gaps = c.results.filter((r) => r.rule.code.startsWith("R") && r.status !== "na" && r.value < 1).length;
    await createAdminClient().from("compliance_snapshots").upsert({
      waqf_id: waqfId,
      taken_on: new Date(nowMs + 3 * 3600_000).toISOString().slice(0, 10),
      regulatory: c.regulatory === null ? null : Math.round(c.regulatory * 10) / 10,
      maturity: c.maturity === null ? null : Math.round(c.maturity * 10) / 10,
      capped: c.capped,
      gaps,
    }, { onConflict: "waqf_id,taken_on" });
  } catch (e) {
    console.error("saveSnapshot", (e as Error).message);
  }
}
