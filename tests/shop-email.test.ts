import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";

const deferred: Array<() => unknown> = [];
vi.mock("next/server", () => ({ after: (fn: () => unknown) => void deferred.push(fn) }));

beforeEach(() => {
  vi.resetModules();
  deferred.length = 0;
  process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "hb-email-"));
  process.env.PHOTON_MOCK = "1";
  process.env.PRIMITIVE_MOCK = "1";
  process.env.NOTIFY_EMAIL = "owner@example.com";
  delete process.env.PRIMITIVE_OWNERS;
});

describe("report_cart check", () => {
  it("accepts a report that matches the page", async () => {
    const { checkCartReport } = await import("@/lib/shop/tools");
    const page = "Your cart\nMorning Ritual Ground Coffee 12 oz\n$17.98\nSubtotal $17.98\nShipping $5.99\nTotal $23.97";
    const report = { lines: [{ name: "Morning Ritual Ground Coffee", qty: 2, unitPrice: 8.99, lineTotal: 17.98 }], total: 23.97 };
    expect(checkCartReport(report, page)).toEqual([]);
  });
  it("rejects arithmetic that doesn't add up and amounts that aren't on the page", async () => {
    const { checkCartReport } = await import("@/lib/shop/tools");
    const page = "Total $23.97";
    const report = { lines: [{ name: "Coffee", qty: 2, unitPrice: 8.99, lineTotal: 9.99 }], total: 19.99 };
    const problems = checkCartReport(report, page);
    expect(problems.join(" ")).toMatch(/2 × 8.99 is not 9.99/);
    expect(problems.join(" ")).toMatch(/line total 9.99 is not on the page/);
    expect(problems.join(" ")).toMatch(/Total 19.99 is not on the page/);
  });
});

describe("prices drawn with superscript cents", () => {
  // Text of the team store's cart page, as the agent's browser read it in a failed run.
  const page =
    "Cart (5)\n* [Field & Pantry Whole Milk, 1 Gallon](/product/pantry-whole-milk)$696\n  −2+\n  Remove\n" +
    "* [Sunny Vine Tomatoes, 1 lb](/product/sunny-vine-tomatoes)$249\n\nSubtotal\n\n$9.45";
  it("reads $696 as $6.96", async () => {
    const { checkCartReport } = await import("@/lib/shop/tools");
    const report = {
      lines: [
        { name: "Field & Pantry Whole Milk, 1 Gallon", qty: 2, unitPrice: 3.48, lineTotal: 6.96 },
        { name: "Sunny Vine Tomatoes, 1 lb", qty: 1, unitPrice: 2.49, lineTotal: 2.49 },
      ],
      total: 9.45,
    };
    expect(checkCartReport(report, page)).toEqual([]);
  });
  it("doesn't read a longer number as a match", async () => {
    const { onPage } = await import("@/lib/shop/tools");
    expect(onPage("$6960", 6.96)).toBe(false);
    expect(onPage("$ 6 96", 6.96)).toBe(true);
    expect(onPage("$1,23456", 1234.56)).toBe(true);
    expect(onPage("Qty 696", 6.96)).toBe(false);
  });
});

describe("email commands", () => {
  it("reads the address out of a From header and only trusts owners", async () => {
    const { emailAddress, isEmailOwner } = await import("@/lib/adapters/primitive");
    expect(emailAddress("Dev <Owner@Example.com>")).toBe("owner@example.com");
    expect(isEmailOwner("Dev <owner@example.com>")).toBe(true);
    expect(isEmailOwner("owner@example.com.evil.io")).toBe(false);
    expect(isEmailOwner("")).toBe(false);
  });

  it("keeps only the new part of a reply", async () => {
    const { replyText } = await import("@/lib/adapters/primitive");
    const body = "yes\n\nOn Sat, Dec 13, 2026 at 9:00 AM Agent <agent@x.dev> wrote:\n> 🛒 Your cart\n> Reply yes";
    expect(replyText(body)).toBe("yes");
    expect(replyText("> quoted only")).toBe("");
  });

  async function post(from: string, body: string) {
    const route = await import("@/app/api/primitive/webhook/route");
    const evt = { event: "email.received", email: { headers: { from, subject: "Your cart" }, parsed: { body_text: body } } };
    return route.POST(new Request("http://localhost/api/primitive/webhook", { method: "POST", body: JSON.stringify(evt) }));
  }

  it("treats an owner's email as a command, answered after the response", async () => {
    const res = await post("Owner <owner@example.com>", "status\n\nOn Sat someone wrote:\n> old");
    expect(res.status).toBe(200);
    expect(deferred).toHaveLength(1);
    await deferred[0]();
    const { read } = await import("@/lib/store");
    const out = read().messages.filter((m) => m.channel === "email" && m.direction === "out").at(-1);
    expect(out?.text).toMatch(/^Re: Your cart\nNo order in progress/);
  });

  it("stores a stranger's email for the agent but never acts on it", async () => {
    const res = await post("Shop <noreply@store.example>", "yes");
    expect(await res.json()).toMatchObject({ stored: true });
    expect(deferred).toHaveLength(0);
    const { read } = await import("@/lib/store");
    expect(read().messages.filter((m) => m.direction === "in")).toHaveLength(1);
  });
});

describe("Primitive General sending: replies only", () => {
  // Live Primitive mode with fetch faked, so we can see which endpoint each email would use.
  function live() {
    delete process.env.PRIMITIVE_MOCK;
    delete process.env.PRIMITIVE_TRUSTED;
    process.env.PRIMITIVE_API_KEY = "prim_test";
    process.env.PRIMITIVE_FROM = "agent@test.primitive.email";
    const calls: Array<{ url: string; body: Record<string, unknown> }> = [];
    vi.stubGlobal("fetch", async (url: string, init: RequestInit) => {
      calls.push({ url, body: JSON.parse(String(init.body)) });
      return new Response(JSON.stringify({ success: true, data: { id: "sent_1" } }), { status: 200 });
    });
    return calls;
  }
  const ownerEmail = (id = "em_1") => ({
    event: "email.received",
    email: { id, headers: { from: "Owner <owner@example.com>", subject: "Groceries", message_id: "<m1@x>" }, parsed: { body_text: "status" } },
  });

  it("answers an owner's email with the reply endpoint, not a new email", async () => {
    const calls = live();
    try {
      process.env.PRIMITIVE_WEBHOOK_SECRET = "whsec_test";
      const route = await import("@/app/api/primitive/webhook/route");
      const body = JSON.stringify(ownerEmail());
      const t = Math.floor(Date.now() / 1000);
      const v1 = crypto.createHmac("sha256", "whsec_test").update(`${t}.${body}`).digest("hex");
      const res = await route.POST(
        new Request("http://localhost/api/primitive/webhook", { method: "POST", body, headers: { "primitive-signature": `t=${t},v1=${v1}` } }),
      );
      expect(res.status).toBe(200);
      await deferred[0]();
    } finally {
      vi.unstubAllGlobals();
    }
    expect(calls.map((c) => c.url)).toEqual(["https://api.primitive.dev/v1/emails/em_1/reply"]);
    expect(calls[0].body).toEqual({ body_text: expect.stringMatching(/^No order in progress/) });
  });

  it("sends order updates by email only while the owner is talking by email, as a reply in their thread", async () => {
    const calls = live();
    try {
      const { notify } = await import("@/lib/adapters/notify");
      const { recordOwnerEmail } = await import("@/lib/adapters/primitive");
      const { update } = await import("@/lib/store");
      await notify("🛒 Your cart is ready"); // nobody has emailed: no email at all
      recordOwnerEmail({ id: "em_9", from: "owner@example.com", subject: "Groceries", body: "towels" });
      await notify("🛒 Your cart is ready");
      update((db) => void (db.lastInbound = "photon")); // they moved to iMessage
      await notify("✅ Order placed");
    } finally {
      vi.unstubAllGlobals();
    }
    expect(calls.map((c) => c.url)).toEqual(["https://api.primitive.dev/v1/emails/em_9/reply"]);
  });

  it("starts new emails only once the organization is Trusted", async () => {
    const calls = live();
    process.env.PRIMITIVE_TRUSTED = "1";
    try {
      const { notify } = await import("@/lib/adapters/notify");
      await notify("🛒 Your cart is ready");
    } finally {
      vi.unstubAllGlobals();
      delete process.env.PRIMITIVE_TRUSTED;
    }
    expect(calls.map((c) => c.url)).toEqual(["https://api.primitive.dev/v1/send-mail"]);
    expect(calls[0].body).toMatchObject({ to: "owner@example.com", from: "agent@test.primitive.email" });
  });
});
