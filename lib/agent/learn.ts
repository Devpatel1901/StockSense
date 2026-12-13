// "Read your own traces and do better next time."
// After each run the model reads the trace (from traceroot if configured, else the local step log)
// and writes a few short lessons. The next run of the same chore gets them in its system prompt.
import { generateText, Output } from "ai";
import { z } from "zod";
import { model } from "../llm";
import { fetchTrace } from "../tracing";
import { read, update, now, type Run } from "../store";

const MAX_LESSONS = 8;

export function lessonsFor(choreId: string): string[] {
  return read().lessons.filter((l) => l.choreId === choreId).slice(-MAX_LESSONS).map((l) => l.text);
}

/**
 * task: the instructions the run was given. The learner sees them so it can't write a lesson that overrides
 * them: in testing it wrote "stop at the cart page" for a task that says to go on to checkout review,
 * and the next run obeyed the lesson and gave up.
 */
export async function learnFromRun(run: Run, task?: string): Promise<string[]> {
  const trace = run.traceId ? await fetchTrace(run.traceId) : undefined;
  const evidence = JSON.stringify(trace ?? { steps: run.steps, status: run.status, summary: run.summary, error: run.error }).slice(0, 30_000);
  const { output: object } = await generateText({
    model: model(),
    output: Output.object({ schema: z.object({ lessons: z.array(z.string()).max(3) }) }),
    prompt: `You are reviewing a browser agent's run of the chore "${run.choreId}" (outcome: ${run.status}).
${task ? `The task instructions (fixed: every future run gets these, with a different request each time):\n"""${task.slice(0, 4000)}"""\n` : ""}Existing lessons: ${JSON.stringify(lessonsFor(run.choreId))}
Trace:
${evidence}

Write up to 3 NEW, short, concrete lessons that would make the next run faster or safer
(e.g. which element to use, a step to skip, a trap to avoid). Skip anything already covered. Return [] if nothing new.
Rules for every lesson:
- It must never contradict, narrow or cut short the task instructions (e.g. "stop earlier", "skip a step the task requires").
  If the run went wrong by following the task, describe how to follow it better, not how to avoid it.
- It must hold for any future request: never name products, quantities or totals from this run's order.
- It is about this site's pages and controls, or about the agent's own mistakes in the trace.`,
  });
  update((db) => {
    for (const text of object.lessons) db.lessons.push({ choreId: run.choreId, text, fromRunId: run.id, at: now() });
  });
  return object.lessons;
}
