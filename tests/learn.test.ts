// The learner: what it reads from a trace, and what it keeps. The model call and traceroot are faked.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Trace } from "@/lib/agent/learn";

const seen = vi.hoisted(() => ({ prompts: [] as string[], traces: [] as unknown[] }));
vi.mock("ai", async (orig) => ({
  ...(await orig<typeof import("ai")>()),
  generateText: async ({ prompt }: { prompt: string }) => {
    seen.prompts.push(prompt);
    return { output: { lessons: ["Use the Continue to review button after filling delivery details."] } };
  },
}));
vi.mock("@/lib/tracing", () => ({ fetchTrace: async () => seen.traces.shift() }));

beforeEach(() => {
  vi.resetModules();
  seen.prompts = [];
  seen.traces = [];
  process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "hb-learn-"));
});

const span = (name: string, at: number, extra: Record<string, unknown> = {}) => ({
  span_id: `${name}-${at}`,
  name,
  span_kind: "SPAN",
  status: "OK",
  span_start_time: `2026-12-13T23:07:${String(at).padStart(2, "0")}.000000`,
  ...extra,
});
const tool = (name: string, at: number, input: unknown, output: unknown, extra: Record<string, unknown> = {}) =>
  span(`tool.${name}`, at, { span_kind: "TOOL", input: JSON.stringify(input), output: JSON.stringify(output), ...extra });
const chat = (at: number, parts: unknown[]) =>
  span("chat gpt-5.4-mini", at, { span_kind: "LLM", input: "[huge prompt]", output: JSON.stringify([{ role: "assistant", parts }]) });

/**
 * Shaped like a real order trace: the webhook request first, the agent span inside it (parent links as traceroot
 * reports them), telemetry recorded more than once, and the learner's own model call after the run.
 */
const inRun = { parent_span_id: "agent" };
const trace: Trace = {
  trace_id: "t1",
  trace_url: "https://app.traceroot.ai/projects/p/traces/t1",
  spans: [
    span("POST", 1, { span_id: "root" }),
    span("middleware POST", 2, { parent_span_id: "root" }),
    span("executing api route (app) /api/photon/webhook", 3, { span_id: "route", parent_span_id: "root" }),
    span("fetch GET https://api.notte.cc/sessions/start", 4, { parent_span_id: "route" }),
    span("order.place", 5, { span_kind: "AGENT", span_id: "agent", parent_span_id: "route" }),
    chat(6, [{ type: "tool_call", name: "observe" }]),
    chat(6, [{ type: "tool_call", name: "observe" }]),
    tool("observe", 7, {}, { url: "https://store/cart", text: "Cart (1)" }, inRun),
    tool("click", 9, { target: "B2" }, { success: true, message: "Clicked Continue to payment" }, { span_id: "c9", parent_span_id: "agent" }),
    { ...chat(10, [{ type: "text", content: "The payment form is showing; signing in to ParaBank." }]), ...inRun },
    { ...chat(10, [{ type: "text", content: "The payment form is showing; signing in to ParaBank." }]), ...inRun },
    tool("click", 12, { target: "B5" }, { blocked: true, message: "amount mismatch" }, { status: "ERROR", status_message: "blocked by gate", ...inRun }),
    span("fetch POST https://api.openai.com/v1/responses", 13, { status: "ERROR", status_message: "429 rate limited", parent_span_id: "c9" }),
    // After the run: the learner's own call, and a failed request in the webhook. Neither is the agent's doing.
    { ...chat(20, [{ type: "text", content: '{"lessons":["an old lesson"]}' }]), parent_span_id: "route" },
    span("fetch POST https://api.photon.codes/v1/projects/p/messages", 21, { status: "ERROR", status_message: "timeout", parent_span_id: "route" }),
  ],
};

describe("traceSteps", () => {
  it("keeps the agent's steps in order and drops web-server spans, copies, and what came after the run", async () => {
    const { traceSteps } = await import("@/lib/agent/learn");
    const steps = traceSteps(trace);
    expect(steps).toEqual([
      'observe {} → {"url":"https://store/cart","text":"Cart (1)"}',
      'click {"target":"B2"} → {"success":true,"message":"Clicked Continue to payment"}',
      "model said: The payment form is showing; signing in to ParaBank.",
      'click {"target":"B5"} → {"blocked":true,"message":"amount mismatch"} [ERROR: blocked by gate]',
      "error in fetch POST https://api.openai.com/v1/responses: 429 rate limited",
    ]);
    expect(steps.join("\n")).not.toMatch(/webhook|middleware|old lesson|photon/);
  });
});

describe("runDigest", () => {
  const run = { id: "r1", userId: "me", choreId: "shop.place:harbor-store", status: "failed" as const, steps: [], startedAt: "", summary: "Payment failed." };

  it("leads with how the run ended and links the trace", async () => {
    const { runDigest } = await import("@/lib/agent/learn");
    const d = runDigest(run, ["observe {} → ok", "click → ok"], "https://app.traceroot.ai/t/1");
    expect(d).toBe("Outcome: failed.\nAgent's own summary: Payment failed.\nTrace: https://app.traceroot.ai/t/1\nSteps (2):\n1. observe {} → ok\n2. click → ok");
  });

  it("over budget, cuts the middle and keeps the start and the end, where runs fail", async () => {
    const { runDigest } = await import("@/lib/agent/learn");
    const steps = Array.from({ length: 200 }, (_, i) => `step ${i + 1} ${"x".repeat(80)}`);
    steps[199] = "click Pay → ParaBank could not complete that request";
    const d = runDigest(run, steps, undefined, 4000);
    expect(d.length).toBeLessThanOrEqual(4000);
    expect(d).toMatch(/\n1\. step 1 /);
    expect(d).toMatch(/… \d+ steps omitted …/);
    expect(d).toMatch(/200\. click Pay → ParaBank could not complete that request$/);
  });
});

describe("learnFromRun", () => {
  const run = (over: Record<string, unknown> = {}) => ({
    id: "run_1",
    userId: "me",
    choreId: "shop.build:harbor-store",
    status: "failed" as const,
    steps: [{ at: "", tool: "observe", input: {}, output: { text: "local log page" } }],
    startedAt: "",
    traceId: "t1",
    ...over,
  });

  it("reads the agent's steps from the traceroot trace and links each lesson to it", async () => {
    seen.traces = [trace];
    const { learnFromRun, lessonsFor } = await import("@/lib/agent/learn");
    const { read } = await import("@/lib/store");
    await learnFromRun(run(), "3. Go to checkout to see the real total.");
    const prompt = seen.prompts[0];
    expect(prompt).toMatch(/from the traceroot trace/);
    expect(prompt).toMatch(/2\. click \{"target":"B2"\}/);
    expect(prompt).not.toMatch(/api\/photon\/webhook/);
    expect(lessonsFor("shop.build:harbor-store")).toHaveLength(1);
    expect(read().lessons[0]).toMatchObject({ fromRunId: "run_1", traceId: "t1", traceUrl: "https://app.traceroot.ai/projects/p/traces/t1" });
  });

  it("gives the learner the task and the rules a lesson must follow", async () => {
    seen.traces = [trace];
    const { learnFromRun } = await import("@/lib/agent/learn");
    await learnFromRun(run(), "3. Go to checkout to see the real total. Stop at the review step.");
    expect(seen.prompts[0]).toMatch(/task instructions \(fixed[\s\S]*Go to checkout to see the real total/);
    expect(seen.prompts[0]).toMatch(/never contradict, narrow or cut short the task/);
    expect(seen.prompts[0]).toMatch(/never name products, quantities or totals from this run's order/);
  });

  it("falls back to the local step log without traceroot, and stores no trace link", async () => {
    const { learnFromRun } = await import("@/lib/agent/learn");
    const { read } = await import("@/lib/store");
    await learnFromRun(run({ traceId: undefined }));
    expect(seen.prompts[0]).toMatch(/from the local step log[\s\S]*1\. observe \{\} → \{"text":"local log page"\}/);
    expect(read().lessons[0].traceUrl).toBeUndefined();
  });
});
