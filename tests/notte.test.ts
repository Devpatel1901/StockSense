import { beforeEach, describe, expect, it, vi } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

// A fake Notte API: records profile calls, so we can see what ensureProfile asks Notte to do.
const calls = vi.hoisted(() => ({ get: [] as string[], create: [] as string[], config: [] as Array<{ id: string; body: Record<string, unknown> }> }));
vi.mock("notte-sdk", () => ({
  NotteClient: class {
    profiles = {
      get: async (id: string) => void calls.get.push(id),
      create: async ({ name }: { name: string }) => (calls.create.push(name), { profile_id: `prof_${calls.create.length}` }),
      sessionConfigSet: async (id: string, body: Record<string, unknown>) => void calls.config.push({ id, body }),
    };
  },
}));

beforeEach(() => {
  vi.resetModules();
  calls.get = [];
  calls.create = [];
  calls.config = [];
  process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "hb-notte-"));
  process.env.NOTTE_API_KEY = "test";
  delete process.env.NOTTE_VIEWPORT_WIDTH;
  delete process.env.NOTTE_VIEWPORT_HEIGHT;
});

describe("live viewer", () => {
  it("appends embed params to a viewer URL that already has a query", async () => {
    const { embedUrl } = await import("@/lib/notte");
    expect(embedUrl("https://console.notte.cc/static/viewer?ws=wss://x&jwt=y")).toBe(
      "https://console.notte.cc/static/viewer?ws=wss://x&jwt=y&mode=embed-minimal&interactive=1",
    );
  });
  it("makes a watch-only link for chat: no takeover", async () => {
    const { embedUrl, watchUrl } = await import("@/lib/notte");
    const u = new URL(watchUrl(embedUrl("https://console.notte.cc/static/viewer?ws=wss://x&jwt=y")));
    expect(u.searchParams.has("interactive")).toBe(false);
    expect(u.searchParams.get("jwt")).toBe("y");
  });
  it("defaults to the 430x655 mobile viewport", async () => {
    const { viewerAspectRatio } = await import("@/lib/notte");
    expect(viewerAspectRatio()).toBe("430 / 655");
  });
});

describe("profiles", () => {
  it("creates a profile per store key, with the viewport saved on it", async () => {
    process.env.NOTTE_VIEWPORT_WIDTH = "1280";
    process.env.NOTTE_VIEWPORT_HEIGHT = "800";
    const { ensureProfile } = await import("@/lib/notte");
    const id = await ensureProfile("me", "store-harbor-store");
    expect(calls.create).toEqual(["hackathon-me-store-harbor-store"]);
    expect(calls.config).toEqual([{ id, body: { viewport_width: 1280, viewport_height: 800 } }]);
    expect(await ensureProfile("me", "store-harbor-store")).toBe(id);
    expect(calls.create).toHaveLength(1);
  });

  it("brings an existing profile's viewport up to date once per process", async () => {
    const first = await import("@/lib/notte");
    const id = await first.ensureProfile("me", "store-x");
    // A new process (fresh module) with a desktop viewport now in .env.
    vi.resetModules();
    calls.config = [];
    process.env.NOTTE_VIEWPORT_WIDTH = "1280";
    process.env.NOTTE_VIEWPORT_HEIGHT = "800";
    const { ensureProfile } = await import("@/lib/notte");
    expect(await ensureProfile("me", "store-x")).toBe(id);
    await ensureProfile("me", "store-x");
    expect(calls.config).toEqual([{ id, body: { viewport_width: 1280, viewport_height: 800 } }]);
  });
});
