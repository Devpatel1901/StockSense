// "Read your own traces and do better next time."
// After each run, the model reads a digest of the run's trace (from traceroot if configured, else the local
// step log) and writes a few short lessons. The next run of the same task gets them in its system prompt.
// Each lesson keeps a link to the trace it came from, so you can check what taught it.
import { generateText, Output } from "ai";
import { z } from "zod";
import { model } from "../llm";
import { fetchTrace } from "../tracing";
import { read, update, now, type Run } from "../store";

const MAX_LESSONS = 8;
/** Characters of evidence the learner reads. Spent on the agent's own steps, never on web-server spans. */
const DIGEST_BUDGET = 30_000;

export function lessonsFor(choreId: string): string[] {
  return read().lessons.filter((l) => l.choreId === choreId).slice(-MAX_LESSONS).map((l) => l.text);
}

/** The parts of a traceroot trace (GET /api/v1/public/traces/{id}?fields=full) the digest reads. */
export type TraceSpan = {
  span_id?: string;
  parent_span_id?: string | null;
  name?: string;
  span_kind?: string;
  span_start_time?: string;
  status?: string;
  status_message?: string | null;
  error_type?: string | null;
  input?: unknown;
  output?: unknown;
};
export type Trace = { trace_id?: string; trace_url?: string; spans?: TraceSpan[] };

const clip = (s: string, n: number) => (s.length > n ? `${s.slice(0, n)}…` : s);
const oneLine = (v: unknown) => (typeof v === "string" ? v : JSON.stringify(v ?? "")).replace(/\s+/g, " ").trim();

/** Text the model wrote at one step (its reasoning or final answer). Tool calls are already in the tool spans. */
function modelText(output: unknown): string {
  try {
    const msgs = (typeof output === "string" ? JSON.parse(output) : output) as Array<{ parts?: Array<{ type?: string; content?: string }> }>;
    return msgs
      .flatMap((m) => m.parts ?? [])
      .filter((p) => p.type === "text" && p.content)
      .map((p) => p.content!)
      .join(" ");
  } catch {
    return "";
  }
}

const failed = (s: TraceSpan) => Boolean(s.status && !/^(ok|unset)$/i.test(s.status)) || Boolean(s.error_type);

/**
 * The agent's own steps from a trace, in order: each tool call with its input and result, what the model said,
 * and errors. Web-server and HTTP spans are dropped (a run started by a webhook has the whole request in its trace,
 * and it comes first). Copies of the same event are kept once.
 */
/**
 * Spans inside the run's own agent span (order.* or chore.*). The trace also holds what surrounds the run:
 * the webhook request that started it, and the learner's own model call afterwards.
 */
function runSpans(spans: TraceSpan[]): TraceSpan[] {
  const roots = spans.filter((s) => /^(order|chore)\./.test(s.name ?? "") && s.span_id);
  if (!roots.length) return spans;
  const children = new Map<string, TraceSpan[]>();
  for (const s of spans) if (s.parent_span_id) children.set(s.parent_span_id, [...(children.get(s.parent_span_id) ?? []), s]);
  const inside: TraceSpan[] = [];
  const queue = [...roots];
  while (queue.length) {
    const s = queue.shift()!;
    inside.push(s);
    queue.push(...(children.get(s.span_id ?? "") ?? []));
  }
  return inside;
}

export function traceSteps(trace: Trace): string[] {
  const spans = runSpans(trace.spans ?? []).sort((a, b) => String(a.span_start_time ?? "").localeCompare(String(b.span_start_time ?? "")));
  const steps: string[] = [];
  for (const s of spans) {
    const name = s.name ?? "";
    let line: string | undefined;
    if (name.startsWith("tool.")) {
      line = `${name.slice(5)} ${clip(oneLine(s.input), 300)} → ${clip(oneLine(s.output), 700)}`;
      if (failed(s)) line += ` [${s.status}${s.status_message ? `: ${s.status_message}` : ""}]`;
    } else if (s.span_kind === "LLM" && name.startsWith("chat")) {
      const said = modelText(s.output);
      if (said) line = `model said: ${clip(oneLine(said), 600)}`;
    } else if (failed(s)) {
      line = `error in ${clip(name, 80)}: ${clip(oneLine(s.status_message ?? s.error_type ?? s.status), 300)}`;
    }
    if (line && line !== steps.at(-1)) steps.push(line);
  }
  return steps;
}

/** The same steps from the run's local log, when there's no trace. */
export function localSteps(run: Run): string[] {
  return run.steps.map((s) => `${s.tool} ${clip(oneLine(s.input), 300)} → ${clip(oneLine(s.output), 700)}${s.blocked ? " [BLOCKED]" : ""}`);
}

/**
 * What the learner reads: how the run ended, then the numbered steps. Over budget, the middle is cut and the
 * start and the end are kept: the end is where a run fails.
 */
export function runDigest(run: Run, steps: string[], traceUrl?: string, budget = DIGEST_BUDGET): string {
  const head = [
    `Outcome: ${run.status}.`,
    run.summary ? `Agent's own summary: ${clip(oneLine(run.summary), 600)}` : "",
    run.error ? `Error: ${clip(oneLine(run.error), 600)}` : "",
    traceUrl ? `Trace: ${traceUrl}` : "",
    `Steps (${steps.length}):`,
  ]
    .filter(Boolean)
    .join("\n");
  const numbered = steps.map((s, i) => `${i + 1}. ${s}`);
  const size = (lines: string[]) => lines.reduce((n, l) => n + l.length + 1, 0);
  const room = budget - head.length - 100;
  if (size(numbered) <= room) return `${head}\n${numbered.join("\n")}`;
  // Keep the end first (up to 65% of the room), then fill from the start.
  const tail: string[] = [];
  for (let i = numbered.length - 1; i >= 0 && size(tail) + numbered[i].length + 1 <= room * 0.65; i--) tail.unshift(numbered[i]);
  const start: string[] = [];
  for (const l of numbered.slice(0, numbered.length - tail.length)) {
    if (size(start) + size(tail) + l.length + 1 > room) break;
    start.push(l);
  }
  const omitted = numbered.length - start.length - tail.length;
  return [head, ...start, `… ${omitted} steps omitted …`, ...tail].join("\n");
}

/**
 * task: the instructions the run was given. The learner sees them so it can't write a lesson that overrides
 * them: in testing it wrote "stop at the cart page" for a task that says to go on to checkout review,
 * and the next run obeyed the lesson and gave up.
 */
/** The run's trace, once traceroot has its tool spans. Ingestion can lag the flush by a few seconds. */
async function traceWithSteps(traceId: string, tries = 3, waitMs = 3000): Promise<{ trace?: Trace; steps: string[] }> {
  let trace: Trace | undefined;
  for (let i = 0; i < tries; i++) {
    if (i) await new Promise((r) => setTimeout(r, waitMs));
    trace = (await fetchTrace(traceId).catch(() => undefined)) as Trace | undefined;
    if (!trace) return { steps: [] }; // tracing off, or the API refused: no point waiting
    const steps = traceSteps(trace);
    if (steps.length) return { trace, steps };
  }
  return { trace, steps: [] };
}

export async function learnFromRun(run: Run, task?: string): Promise<string[]> {
  const { trace, steps: fromTrace } = run.traceId ? await traceWithSteps(run.traceId) : { trace: undefined, steps: [] };
  // A trace without the agent's steps (not exported yet, or tracing off) is no evidence: use the local log.
  const steps = fromTrace.length ? fromTrace : localSteps(run);
  const traceUrl = trace?.trace_url;
  const evidence = runDigest(run, steps, traceUrl);
  const { output: object } = await generateText({
    model: model(),
    output: Output.object({ schema: z.object({ lessons: z.array(z.string()).max(3) }) }),
    prompt: `You are reviewing a browser agent's run of the task "${run.choreId}" (outcome: ${run.status}).
${task ? `The task instructions (fixed: every future run gets these, with a different request each time):\n"""${task.slice(0, 4000)}"""\n` : ""}Existing lessons: ${JSON.stringify(lessonsFor(run.choreId))}
What happened, step by step (${fromTrace.length ? "from the traceroot trace" : "from the local step log"}):
${evidence}

Write up to 3 NEW, short, concrete lessons that would make the next run faster or safer
(e.g. which element to use, a step to skip, a trap to avoid). Skip anything already covered. Return [] if nothing new.
Rules for every lesson:
- It must never contradict, narrow or cut short the task instructions (e.g. "stop earlier", "skip a step the task requires").
  If the run went wrong by following the task, describe how to follow it better, not how to avoid it.
- It must hold for any future request: never name products, quantities or totals from this run's order.
- It is about this site's pages and controls, or about the agent's own mistakes in the steps above.`,
  });
  update((db) => {
    for (const text of object.lessons)
      db.lessons.push({ choreId: run.choreId, text, fromRunId: run.id, at: now(), ...(run.traceId ? { traceId: run.traceId } : {}), ...(traceUrl ? { traceUrl } : {}) });
  });
  return object.lessons;
}
