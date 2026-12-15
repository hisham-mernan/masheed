import Anthropic from "@anthropic-ai/sdk";
import { createClient, getUser } from "@/lib/supabase/server";
import { getWaqfScope } from "@/lib/waqf-scope";
import { loadCompliance } from "@/lib/compliance/load";
import { RULES } from "@/lib/compliance/rules";
import { riyadhToday } from "@/lib/deadlines";
import { ASSISTANT_MODES, QUESTION_MAX, SYSTEM_PROMPT, taskText, waqfContext, type AssistantMode } from "@/lib/compliance/assistant";

// The Rulebook assistant: explains a rule, lists what the waqf is missing, drafts a filing
// or answers a question, from the waqf's evaluated compliance status. Streams plain text.
// Needs ANTHROPIC_API_KEY. Each request is logged (migration 41), at most 30 per user per day.
export const dynamic = "force-dynamic";
export const maxDuration = 120;

const MODEL = "claude-opus-5-5";

const say = (msg: string, status: number) =>
  new Response(msg, { status, headers: { "content-type": "text/plain; charset=utf-8", "cache-control": "no-store" } });

export async function POST(request: Request) {
  if (!process.env.ANTHROPIC_API_KEY) return say("المساعد غير مفعّل بعد: يحتاج مفتاح Anthropic في إعدادات الخادم.", 503);

  let body: { mode?: unknown; rule?: unknown; question?: unknown };
  try { body = await request.json(); } catch { return say("طلب غير صالح.", 400); }
  const mode = String(body.mode || "") as AssistantMode;
  const rule = body.rule ? String(body.rule) : null;
  const question = String(body.question || "").slice(0, QUESTION_MAX + 1);
  if (!ASSISTANT_MODES.includes(mode)) return say("طلب غير صالح.", 400);
  if ((mode === "explain" || mode === "draft") && !RULES.some((r) => r.code === rule)) return say("اختر قاعدة.", 400);
  if (mode === "ask" && question.trim().length < 3) return say("اكتب سؤالك.", 400);
  if (question.length > QUESTION_MAX) return say(`السؤال أطول من ${QUESTION_MAX} حرف.`, 400);

  const supabase = await createClient();
  const { data: { user } } = await getUser(supabase);
  if (!user) return say("سجّل الدخول أولاً.", 401);
  const { data: profile } = await supabase.from("profiles").select("role, waqf_id, is_platform_admin").eq("id", user.id).single();
  if (!profile || (!profile.is_platform_admin && !["admin", "supervisor", "auditor"].includes(profile.role || ""))) return say("المساعد متاح لمدير الوقف والمشرف والمراجع.", 403);
  const scope = profile.is_platform_admin ? await getWaqfScope() : null;
  const waqfId = scope && scope !== "all" ? scope : profile.waqf_id;
  if (!waqfId) return say("اختر وقفاً محدداً أولاً.", 400);

  // Log first: the trigger enforces the daily limit before any cost is incurred
  const { data: logged, error: logErr } = await supabase.from("assistant_requests")
    .insert({ waqf_id: waqfId, mode, rule_code: mode === "explain" || mode === "draft" ? rule : null }).select("id").single();
  if (logErr || !logged) {
    if (logErr?.message?.includes("assistant_daily_limit")) return say("بلغت حد اليوم (30 طلباً). يتجدد الحد غداً.", 429);
    return say("تعذّر تسجيل الطلب. حاول مرة أخرى.", 500);
  }
  const finish = (status: "ok" | "refused" | "error", usage?: { input_tokens: number; output_tokens: number; cache_read_input_tokens?: number | null; cache_creation_input_tokens?: number | null }) =>
    supabase.from("assistant_requests").update({
      status,
      input_tokens: usage ? usage.input_tokens + (usage.cache_read_input_tokens || 0) + (usage.cache_creation_input_tokens || 0) : null,
      output_tokens: usage?.output_tokens ?? null,
    }).eq("id", logged.id);

  const now = Date.now();
  const [c, { data: waqf }] = await Promise.all([
    loadCompliance(supabase, waqfId, now),
    supabase.from("waqfs").select("type").eq("id", waqfId).single(),
  ]);
  if (!c) { await finish("error"); return say("تعذّر تحميل بيانات الوقف.", 500); }

  const context = waqfContext(c.results, { regulatory: c.regulatory, maturity: c.maturity, capped: c.capped, tierKnown: c.tierKnown, type: waqf?.type ?? null, today: riyadhToday(now) });
  const client = new Anthropic();
  const stream = client.beta.messages.stream({
    model: MODEL,
    max_tokens: 16000,
    output_config: { effort: "medium" },
    // On a policy decline the API reruns the request on a suitable fallback model
    betas: ["server-side-fallback-2026-07-01"],
    fallbacks: "default",
    system: [{ type: "text", text: SYSTEM_PROMPT, cache_control: { type: "ephemeral" } }],
    messages: [{ role: "user", content: `The waqf's current compliance status:\n${context}\n\nRequest:\n${taskText(mode, rule, question)}` }],
  });

  const enc = new TextEncoder();
  const body$ = new ReadableStream<Uint8Array>({
    async start(controller) {
      // The reader may have gone (page closed): then writes are dropped and the request is still logged
      const push = (t: string) => { try { controller.enqueue(enc.encode(t)); } catch { /* closed */ } };
      stream.on("text", push);
      try {
        const msg = await stream.finalMessage();
        if (msg.stop_reason === "refusal") {
          push("\n\nتعذّر على المساعد إكمال هذا الطلب. أعد صياغته أو اسأل عن قاعدة محددة.");
          await finish("refused", msg.usage);
        } else {
          if (msg.stop_reason === "max_tokens") push("\n\n(انقطع الرد لطوله. اطلب جزءاً أصغر.)");
          await finish("ok", msg.usage);
        }
      } catch (err) {
        const busy = err instanceof Anthropic.RateLimitError || (err instanceof Anthropic.APIError && (err.status === 529 || err.status === 503));
        push(busy ? "\n\nالخدمة مشغولة الآن. حاول بعد دقيقة." : "\n\nتعذّر الحصول على رد. حاول مرة أخرى.");
        await finish("error");
      }
      try { controller.close(); } catch { /* closed */ }
    },
    cancel() { stream.abort(); },
  });
  return new Response(body$, { headers: { "content-type": "text/plain; charset=utf-8", "cache-control": "no-store", "x-accel-buffering": "no" } });
}
