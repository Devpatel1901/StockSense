// The learner sees the task, so its lessons can't override it. The model call itself is faked.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";

const seen = vi.hoisted(() => ({ prompts: [] as string[] }));
vi.mock("ai", async (orig) => ({
  ...(await orig<typeof import("ai")>()),
  generateText: async ({ prompt }: { prompt: string }) => {
    seen.prompts.push(prompt);
    return { output: { lessons: ["Use the Continue to review button after filling delivery details."] } };
  },
}));

beforeEach(() => {
  vi.resetModules();
  seen.prompts = [];
  process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "hb-learn-"));
  delete process.env.TRACEROOT_API_KEY;
});

describe("learnFromRun", () => {
  it("gives the learner the task and the rules a lesson must follow", async () => {
    const { learnFromRun, lessonsFor } = await import("@/lib/agent/learn");
    const run = { id: "run_1", userId: "me", choreId: "shop.build:harbor-store", status: "failed" as const, steps: [], startedAt: "" };
    await learnFromRun(run, "3. Go to checkout to see the real total. Stop at the review step.");
    expect(seen.prompts[0]).toMatch(/task instructions \(fixed[\s\S]*Go to checkout to see the real total/);
    expect(seen.prompts[0]).toMatch(/never contradict, narrow or cut short the task/);
    expect(seen.prompts[0]).toMatch(/never name products, quantities or totals from this run's order/);
    expect(lessonsFor("shop.build:harbor-store")).toEqual(["Use the Continue to review button after filling delivery details."]);
  });
});
