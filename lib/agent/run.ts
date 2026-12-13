// One agent run: Notte session on the user's profile -> LLM tool loop -> verify -> stop session -> learn.
// runTask is the general loop; runChore runs one of lib/agent/chores.ts, and lib/shop/phases.ts runs restock orders.
import { generateText, stepCountIs, hasToolCall, type ToolSet } from "ai";
import { model } from "../llm";
import { notte, ensureProfile, startAgentSession, stopSession } from "../notte";
import { initTracing, observe, updateCurrentTrace, getCurrentTraceId, flushTraces } from "../tracing";
import { read, update, id, now, type Run } from "../store";
import { getChore } from "./chores";
import { buildTools, type ToolCtx } from "./tools";
import { learnFromRun, lessonsFor } from "./learn";
import { notify } from "../adapters/notify";
import { config } from "../config";

const SYSTEM = `You are a careful personal agent that does chores in a real browser on the user's behalf.
- Start with observe. Only use targets exactly as listed by the latest observe (element ids or formFields selectors). Never invent selectors.
- Before clicking anything that sends money, submits a payment, cancels, or disputes, call request_approval with the exact payee and amount shown on the page. If it is not approved, stop.
- Never invent data. If you are logged out or blocked, call finish with success=false and say what the human must do.
- Finish with finish(success, summary). Be honest: success only if the page confirms it.`;

export type RunOptions = { userId?: string; maxSteps?: number; onStart?: (run: Run) => void };

export type TaskSpec = {
  /** Lessons are stored under this key, and it names the trace: a chore id, or "shop.<phase>". */
  key: string;
  /** Root span name in traceroot. Default `chore.<key>`. */
  traceName?: string;
  /** Groups several runs into one traceroot session, e.g. all phases of one order. Default: the run id. */
  traceSession?: string;
  title: string;
  startUrl: string;
  task: string;
  /** Yes/no question Notte answers on the final page. The run only succeeds if it passes. */
  successCheck: string;
  system?: string;
  orderId?: string;
  /** Tools added to (or replacing) the standard browser tools. */
  tools?: (ctx: ToolCtx) => ToolSet;
  /** Standard tools this task must not have, e.g. request_approval when approval happened in chat. */
  omitTools?: string[];
  /** Runs after the run record exists and before the agent starts, e.g. to grant a pre-approval. */
  prepare?: (run: Run, ctx: ToolCtx) => void;
  /** Send the "Starting" and "Done/Failed" messages. Default true; order phases send their own. */
  announce?: boolean;
  /** Run on this separate Notte profile of the user (e.g. one per store). Default: the user's main profile. */
  profileKey?: string;
  /** Save cookies and localStorage back to the profile when the run ends. See startAgentSession. */
  persist?: boolean;
  /** Extra trace metadata, e.g. which store. */
  metadata?: Record<string, string>;
};

export type TaskResult = { run: Run; ctx: ToolCtx };

export async function runTask(spec: TaskSpec, opts: RunOptions = {}): Promise<TaskResult> {
  initTracing();
  const userId = opts.userId ?? "me";
  const announce = spec.announce ?? true;
  const profileId = await ensureProfile(userId, spec.profileKey);
  const run: Run = { id: id("run"), userId, choreId: spec.key, orderId: spec.orderId, status: "running", steps: [], startedAt: now() };
  update((db) => void db.runs.push(run));
  const patch = (p: Partial<Run>) =>
    update((db) => Object.assign(db.runs.find((r) => r.id === run.id)!, p));
  let ctx: ToolCtx | undefined;

  await observe({ name: spec.traceName ?? `chore.${spec.key}`, type: "agent", userId, sessionId: spec.traceSession ?? run.id }, async () => {
    patch({ traceId: getCurrentTraceId() });
    const { sessionId, viewerUrl } = await startAgentSession(profileId, spec.persist);
    patch({ sessionId, viewerUrl });
    updateCurrentTrace({ tags: [spec.key], metadata: { notteSessionId: sessionId, profileId, runId: run.id, ...(spec.orderId ? { orderId: spec.orderId } : {}), ...spec.metadata } });
    ctx = { runId: run.id, sessionId, elements: new Map() };
    spec.prepare?.(read().runs.find((r) => r.id === run.id)!, ctx);
    opts.onStart?.(read().runs.find((r) => r.id === run.id)!);
    if (announce) await notify(`Starting "${spec.title}". Watch live: ${config.appUrl}`);

    try {
      await notte().sessions.execute(sessionId, { type: "goto", url: spec.startUrl });
      const lessons = lessonsFor(spec.key);
      const standard: ToolSet = buildTools(ctx);
      for (const name of spec.omitTools ?? []) delete standard[name];
      const result = await generateText({
        model: model(),
        // Lessons are hints from past traces. The task wins: a lesson that says otherwise is wrong.
        system:
          (spec.system ?? SYSTEM) +
          (lessons.length
            ? `\n\nLessons from your previous runs of this task (hints only; where one conflicts with the task, follow the task):\n- ${lessons.join("\n- ")}`
            : ""),
        prompt: spec.task,
        tools: { ...standard, ...spec.tools?.(ctx) },
        stopWhen: [stepCountIs(opts.maxSteps ?? 30), hasToolCall("finish")],
      });
      // Don't trust the agent's word: ask Notte whether the final page confirms it.
      const { probability } = await notte().sessions.check(sessionId, { question: spec.successCheck });
      const verified = probability >= 0.5;
      // The page check is the source of truth. A model that pays but forgets to call finish still succeeded;
      // a model that claims success on a page that doesn't confirm it did not.
      const success = verified && ctx.finished?.success !== false;
      patch({
        status: success ? "succeeded" : "failed",
        summary: ctx.finished?.summary ?? result.text ?? "Stopped without calling finish.",
        error: ctx.finished?.success && !verified ? `Agent claimed success but the page check failed (p=${probability.toFixed(2)}).` : undefined,
      });
    } catch (e) {
      patch({ status: "failed", error: e instanceof Error ? e.message : String(e) });
    } finally {
      await stopSession(sessionId);
      patch({ endedAt: now() });
    }
  });

  const done = read().runs.find((r) => r.id === run.id)!;
  if (announce) await notify(`${done.status === "succeeded" ? "Done" : "Failed"}: ${spec.title}. ${done.summary ?? done.error ?? ""}`);
  // Send the run's spans to traceroot first: the learner reads the trace back from there.
  await flushTraces();
  await learnFromRun(done, spec.task).catch((e) => console.error("[learn]", e instanceof Error ? e.message : e));
  await flushTraces();
  return { run: read().runs.find((r) => r.id === run.id)!, ctx: ctx ?? { runId: run.id, sessionId: "", elements: new Map() } };
}

export async function runChore(choreId: string, opts: RunOptions = {}): Promise<Run> {
  const chore = getChore(choreId);
  const { run } = await runTask(
    { key: chore.id, title: chore.title, startUrl: chore.startUrl, task: chore.task, successCheck: chore.successCheck },
    opts,
  );
  return run;
}
