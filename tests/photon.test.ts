import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";

// The route defers its work with next/server's after(), which only exists inside a Next request.
// Collect the callbacks instead, so a test can see that work was scheduled without running it.
const deferred: Array<() => unknown> = [];
vi.mock("next/server", () => ({ after: (fn: () => unknown) => void deferred.push(fn) }));

const SECRET = `whsec_${Buffer.from("test-signing-key-32-bytes-long!!").toString("base64")}`;
const OWNER = "+15550100";
const AGENT = "pho_usr_agent";

beforeEach(() => {
  vi.resetModules();
  deferred.length = 0;
  process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "hb-photon-"));
  process.env.PRIMITIVE_MOCK = "1";
  // Live Photon mode (signatures checked). Nothing is sent: the deferred work is never run.
  delete process.env.PHOTON_MOCK;
  process.env.PHOTON_PROJECT_ID = "pho_prj_test";
  process.env.PHOTON_API_KEY = "pho_sk_test";
  process.env.PHOTON_WEBHOOK_SECRET = SECRET;
  process.env.PHOTON_OWNERS = `${OWNER}, owner@example.com`;
});

// Shape from https://photon.codes/docs/beta/message-delivery/event-types and .../get-started/receive-messages
const event = (over: { id?: string; text?: string; from?: string; type?: string; kind?: string; eventType?: string } = {}) => ({
  id: `pho_evt_${over.id ?? "1"}`,
  type: over.eventType ?? "message.received",
  apiVersion: "2026-07-01",
  source: "imessage.photon",
  timestamp: "2026-12-13T19:06:32.000Z",
  data: {
    projectId: "pho_prj_test",
    object: {
      id: `pho_msg_${over.id ?? "1"}`,
      platform: "imessage",
      status: "received",
      content: over.type === "reaction" ? { type: "reaction", reaction: "👍", kind: "emoji" } : { type: "text", format: "plain", text: over.text ?? "status" },
      sentBy: { id: "pho_usr_owner", handle: over.from ?? OWNER, kind: over.kind ?? "human" },
      receivedBy: { id: AGENT, handle: "+14155550188", kind: "agent" },
      space: { id: "pho_spc_1", kind: "direct" },
    },
  },
});

const post = (body: string, opts: { sig?: string; eventId?: string } = {}) => {
  const ts = String(Math.floor(Date.now() / 1000));
  const eventId = opts.eventId ?? JSON.parse(body).id;
  const key = Buffer.from(SECRET.replace(/^whsec_/, ""), "base64");
  const signature = opts.sig ?? `v1,${crypto.createHmac("sha256", key).update(`${eventId}.${ts}.${body}`).digest("base64")}`;
  return new Request("http://localhost/api/photon/webhook", {
    method: "POST",
    body,
    headers: { "content-type": "application/json", "webhook-id": eventId, "webhook-timestamp": ts, "webhook-signature": signature },
  });
};

const load = async () => ({
  ...(await import("@/lib/adapters/photon")),
  ...(await import("@/lib/store")),
  route: await import("@/app/api/photon/webhook/route"),
});

describe("parsePhotonEvent", () => {
  it("reads text, sender handle, conversation and the agent user", async () => {
    const { parsePhotonEvent } = await load();
    expect(parsePhotonEvent(event({ text: "  order coffee " }))).toEqual({
      id: "pho_msg_1",
      text: "order coffee",
      from: OWNER,
      spaceId: "pho_spc_1",
      agentId: AGENT,
      platform: "imessage",
    });
  });
  it("ignores reactions, the agent's own messages and other events", async () => {
    const { parsePhotonEvent } = await load();
    expect(parsePhotonEvent(event({ type: "reaction" }))).toBeUndefined();
    expect(parsePhotonEvent(event({ kind: "agent" }))).toBeUndefined();
    expect(parsePhotonEvent(event({ eventType: "message.delivered" }))).toBeUndefined();
    expect(parsePhotonEvent({})).toBeUndefined();
  });
});

describe("isPhotonOwner", () => {
  it("matches owners however the number is formatted, and emails in any case", async () => {
    const { isPhotonOwner } = await load();
    expect(isPhotonOwner("+1 (555) 010-0")).toBe(true);
    expect(isPhotonOwner("Owner@Example.com")).toBe(true);
    expect(isPhotonOwner("+15559999999")).toBe(false);
  });
  it("refuses everyone in live mode when no owners are set; allows anyone in mock mode", async () => {
    const { isPhotonOwner } = await load();
    expect(isPhotonOwner("+15559999999", [], false)).toBe(false);
    expect(isPhotonOwner("+15559999999", [], true)).toBe(true);
  });
});

describe("POST /api/photon/webhook", () => {
  it("rejects a bad signature with 400, which Photon doesn't retry", async () => {
    const { route } = await load();
    const res = await route.POST(post(JSON.stringify(event()), { sig: "v1,AAAA" }));
    expect(res.status).toBe(400);
    expect(deferred).toHaveLength(0);
  });

  it("answers 200 at once, defers the work, and remembers where to reply", async () => {
    const { route, read } = await load();
    const res = await route.POST(post(JSON.stringify(event({ text: "status" }))));
    expect(res.status).toBe(200);
    expect(deferred).toHaveLength(1);
    expect(read().messages.at(-1)).toMatchObject({ channel: "photon", direction: "in", text: "status", from: OWNER });
    expect(read().photonSpace).toEqual({ spaceId: "pho_spc_1", agentId: AGENT, handle: OWNER, platform: "imessage" });
  });

  it("does nothing the second time Photon retries the same event", async () => {
    const { route } = await load();
    const body = JSON.stringify(event({ id: "retry" }));
    await route.POST(post(body));
    const res = await route.POST(post(body));
    expect(await res.json()).toMatchObject({ duplicate: true });
    expect(deferred).toHaveLength(1);
  });

  it("ignores strangers without replying or recording them", async () => {
    const { route, read } = await load();
    const res = await route.POST(post(JSON.stringify(event({ from: "+15559999999", text: "buy everything" }))));
    expect(res.status).toBe(200);
    expect(deferred).toHaveLength(0);
    expect(read().messages).toHaveLength(0);
  });

  it("acknowledges delivery receipts and reactions without doing anything", async () => {
    const { route } = await load();
    expect((await route.POST(post(JSON.stringify(event({ type: "reaction" }))))).status).toBe(200);
    expect((await route.POST(post(JSON.stringify(event({ id: "2", eventType: "message.delivered" }))))).status).toBe(200);
    expect(deferred).toHaveLength(0);
  });
});

describe("sendPhoton", () => {
  it("replies into the owner's conversation as the agent user", async () => {
    const { route, sendPhoton } = await load();
    await route.POST(post(JSON.stringify(event())));
    const calls: Array<{ url: string; init: RequestInit }> = [];
    vi.stubGlobal("fetch", async (url: string, init: RequestInit) => {
      calls.push({ url, init });
      return new Response(JSON.stringify({ status: "dispatched" }), { status: 202 });
    });
    try {
      await sendPhoton("🛒 Your cart");
    } finally {
      vi.unstubAllGlobals();
    }
    expect(calls).toHaveLength(1);
    expect(calls[0].url).toBe("https://api.photon.codes/v1/projects/pho_prj_test/messages");
    const headers = calls[0].init.headers as Record<string, string>;
    expect(headers).toMatchObject({ Authorization: "Bearer pho_sk_test", "Photon-Version": "2026-07-01" });
    expect(headers["Idempotency-Key"]).toBeTruthy();
    expect(JSON.parse(calls[0].init.body as string)).toEqual({
      spaceId: "pho_spc_1",
      senderId: AGENT,
      content: { type: "text", format: "plain", text: "🛒 Your cart" },
    });
  });

  it("can't start a conversation: until the owner texts first, nothing is sent", async () => {
    const { sendPhoton, read } = await load();
    const fetchSpy = vi.fn();
    vi.stubGlobal("fetch", fetchSpy);
    try {
      await sendPhoton("hello");
    } finally {
      vi.unstubAllGlobals();
    }
    expect(fetchSpy).not.toHaveBeenCalled();
    expect(read().messages.at(-1)).toMatchObject({ direction: "out", text: "hello" });
  });
});
