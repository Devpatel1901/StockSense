// What happens to an order when each agent phase ends. The browser run itself is replaced by a fake.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { TaskSpec } from "@/lib/agent/run";
import type { ToolCtx } from "@/lib/agent/tools";

type Fake = {
  status: "succeeded" | "failed";
  summary?: string;
  cart?: ToolCtx["cart"];
  confirmation?: string;
  confirmationText?: string;
  clickPlaceOrder?: boolean;
  /** The run never starts (e.g. Notte is down). */
  throws?: string;
};
const fake = vi.hoisted(() => ({
  next: undefined as Fake | undefined,
  /** Per store id, for builds that run at several stores at once. Falls back to `next`. */
  byStore: {} as Record<string, Fake>,
  specs: [] as TaskSpec[],
  during: undefined as undefined | (() => void),
}));

vi.mock("@/lib/agent/run", () => {
  return {
    runTask: async (spec: TaskSpec, opts: { onStart?: (r: never) => void }) => {
      // Imported per call: each test resets modules and points DATA_DIR at a fresh folder.
      const store = await import("@/lib/store");
      const approvals = await import("@/lib/trust/approvals");
      fake.specs.push(spec);
      const f = fake.byStore[spec.metadata?.store ?? ""] ?? fake.next!;
      if (f.throws) throw new Error(f.throws);
      const run = {
        id: store.id("run"),
        userId: "me",
        choreId: spec.key,
        orderId: spec.orderId,
        status: "running",
        steps: [],
        startedAt: store.now(),
        viewerUrl: "https://console.notte.cc/static/viewer?ws=wss%3A%2F%2Fs&jwt=t0k&mode=embed-minimal&interactive=1",
      };
      store.update((db) => void db.runs.push(run as never));
      const ctx: ToolCtx = { runId: run.id, sessionId: "s", elements: new Map() };
      spec.prepare?.(run as never, ctx);
      opts.onStart?.(run as never);
      fake.during?.();
      if (f.clickPlaceOrder) approvals.consumeApproval(run.id); // what the click gate does
      Object.assign(ctx, { cart: f.cart, confirmation: f.confirmation, confirmationText: f.confirmationText });
      const done = store.update((db) => Object.assign(db.runs.find((r) => r.id === run.id)!, { status: f.status, summary: f.summary }));
      return { run: done, ctx };
    },
  };
});

beforeEach(() => {
  vi.resetModules();
  fake.next = undefined;
  fake.byStore = {};
  fake.specs = [];
  for (const k of ["STORE_URL", "STORE_PAYEE", "STORE2_URL", "STORE2_NAME"]) delete process.env[k];
  fake.during = undefined;
  process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "hb-phases-"));
  process.env.PHOTON_MOCK = "1";
  process.env.PRIMITIVE_MOCK = "1";
  process.env.STORE_NAME = "Corner Market";
});

const cart = (total: number) => ({
  store: "Corner Market",
  lines: [{ name: "SoftSheet Paper Towels", size: "6 double rolls", qty: 1, unitPrice: total, lineTotal: total }],
  total,
});

async function load() {
  return { ...(await import("@/lib/shop/phases")), ...(await import("@/lib/shop/orders")), ...(await import("@/lib/store")) };
}
const lastMessage = (m: { read: () => { messages: { channel: string; direction: string; text: string }[] } }) =>
  m.read().messages.filter((x) => x.channel === "photon" && x.direction === "out").at(-1)?.text;

describe("build phase", () => {
  it("sends the cart for review when the agent reports one", async () => {
    const m = await load();
    const o = m.createOrder("paper towels");
    fake.next = { status: "succeeded", cart: cart(12.49) };
    await m.runPhase(o.id, "build");
    expect(m.getOrder(o.id)).toMatchObject({ status: "review", cartVersion: 1, cart: { total: 12.49 } });
    expect(m.getOrder(o.id)!.runIds).toHaveLength(1);
    expect(lastMessage(m)).toMatch(/Your cart at Corner Market \(v1\)[\s\S]*SoftSheet[\s\S]*Reply "yes"/);
    // The build run must not be able to ask for or hold a payment approval.
    expect(fake.specs[0].omitTools).toContain("request_approval");
    expect(m.read().approvals).toHaveLength(0);
  });

  it("still shows a reported cart that failed the final check, with a warning", async () => {
    const m = await load();
    const o = m.createOrder("coffee and paper towels");
    fake.next = { status: "failed", summary: "Only paper towels are in the cart; coffee was not added.", cart: cart(12.49) };
    await m.runPhase(o.id, "build");
    expect(m.getOrder(o.id)).toMatchObject({ status: "review", cartVersion: 1, error: "Only paper towels are in the cart; coffee was not added." });
    expect(lastMessage(m)).toMatch(/^⚠️ This may not be what you asked for: Only paper towels[\s\S]*\(v1\)[\s\S]*Reply "yes"/);
    expect(fake.specs[0].successCheck).toMatch(/every product in this request: "coffee and paper towels"/);
  });

  it("fails the order when no cart comes back", async () => {
    const m = await load();
    const o = m.createOrder("unicorn food");
    fake.next = { status: "failed", summary: "No such product." };
    await m.runPhase(o.id, "build");
    expect(m.getOrder(o.id)).toMatchObject({ status: "failed", error: "No such product." });
    expect(lastMessage(m)).toMatch(/couldn't build your cart: No such product/);
  });

  it("stays quiet if the human cancelled while it ran", async () => {
    const m = await load();
    const o = m.createOrder("coffee");
    fake.next = { status: "succeeded", cart: cart(8.99) };
    fake.during = () => m.patchOrder(o.id, (x) => void (x.status = "cancelled"));
    await m.runPhase(o.id, "build");
    expect(m.getOrder(o.id)!.status).toBe("cancelled");
    // Only the live-view link from the start of the run: no cart after a cancel.
    expect(lastMessage(m)).toMatch(/^👀 Watch me shop/);
  });

  it("asks for the usual products on a restock order, and names it by its needs", async () => {
    const m = await load();
    const o = m.createOrder("Restock the usual: paper towels (usually Harbor Paper Towels, 2 Rolls)");
    const need = { need: "paper towels", score: 0.7, reason: "in 3 of your last 4 orders, last Dec 2", products: [{ name: "Harbor Paper Towels, 2 Rolls", qty: 1 }], lastBought: "2026-12-02" };
    m.patchOrder(o.id, (x) => void (x.restock = { trigger: "chat", asOf: "2026-12-13", items: [need], maybe: [] }));
    fake.next = { status: "succeeded", cart: cart(12.49) };
    await m.runPhase(o.id, "build");
    expect(fake.specs[0].task).toMatch(/regular restock: each item names the product they usually buy/);
    expect(m.statusMessage({ ...m.getOrder(o.id)!, status: "building" })).toBe("I'm building your cart for your usual (paper towels). I'll send it when it's ready.");
  });
});

describe("live view", () => {
  it("texts a watch-only link the moment the browser is up, before the cart", async () => {
    const m = await load();
    const o = m.createOrder("paper towels");
    fake.next = { status: "succeeded", cart: cart(12.49) };
    await m.runPhase(o.id, "build");
    const out = m.read().messages.filter((x) => x.channel === "photon" && x.direction === "out").map((x) => x.text);
    expect(out).toHaveLength(2);
    expect(out[0]).toMatch(/^👀 Watch me shop at Corner Market live/);
    const link = new URL(out[0].split("\n")[1]);
    expect(link.searchParams.get("jwt")).toBe("t0k");
    expect(link.searchParams.has("interactive")).toBe(false);
    expect(out[1]).toMatch(/Your cart at Corner Market/);
  });

  it("can be turned off", async () => {
    process.env.LIVE_VIEW_LINKS = "0";
    const m = await load();
    const o = m.createOrder("paper towels");
    fake.next = { status: "succeeded", cart: cart(12.49) };
    await m.runPhase(o.id, "build");
    expect(m.read().messages.filter((x) => x.text.startsWith("👀"))).toHaveLength(0);
    delete process.env.LIVE_VIEW_LINKS;
  });
});

describe("edit phase", () => {
  it("keeps the last good cart when the change fails", async () => {
    const m = await load();
    const o = m.createOrder("towels");
    m.patchOrder(o.id, (x) => Object.assign(x, { status: "editing", cart: cart(12.49), cartVersion: 1, edits: ["add caviar"] }));
    fake.next = { status: "failed", summary: "Caviar isn't sold here." };
    await m.runPhase(o.id, "edit");
    expect(m.getOrder(o.id)).toMatchObject({ status: "review", cartVersion: 1, cart: { total: 12.49 } });
    expect(lastMessage(m)).toMatch(/couldn't make that change: Caviar[\s\S]*\(v1\)/);
  });

  it("bumps the version when the change worked", async () => {
    const m = await load();
    const o = m.createOrder("towels");
    m.patchOrder(o.id, (x) => Object.assign(x, { status: "editing", cart: cart(12.49), cartVersion: 1, edits: ["make it 2"] }));
    fake.next = { status: "succeeded", cart: cart(24.98) };
    await m.runPhase(o.id, "edit");
    expect(m.getOrder(o.id)).toMatchObject({ status: "review", cartVersion: 2, cart: { total: 24.98 } });
    expect(fake.specs[0].task).toMatch(/make it 2/);
  });
});

describe("place phase", () => {
  async function approvedOrder(m: Awaited<ReturnType<typeof load>>, total = 12.49) {
    const o = m.createOrder("towels");
    m.patchOrder(o.id, (x) =>
      Object.assign(x, { status: "placing", cart: cart(total), cartVersion: 2, approved: { version: 2, total, by: "photon:+1555", at: m.now() } }),
    );
    return o;
  }

  it("turns the chat approval into one single-use approval for the exact total", async () => {
    const m = await load();
    const o = await approvedOrder(m, 12.49);
    fake.next = { status: "succeeded", confirmation: "CM-12345", clickPlaceOrder: true };
    await m.runPhase(o.id, "place");
    const [a] = m.read().approvals;
    expect(a).toMatchObject({ action: "place order", payee: "Corner Market", amountUsd: 12.49, status: "approved", decidedBy: "photon:+1555", used: true });
    expect(m.getOrder(o.id)).toMatchObject({ status: "placed", confirmation: "CM-12345" });
    expect(lastMessage(m)).toMatch(/Order placed at Corner Market, #CM-12345\. Total \$12\.49/);
  });

  it("tells the run the cart page may show only the subtotal, so a correct cart isn't changed", async () => {
    const m = await load();
    const o = m.createOrder("groceries");
    const c = { ...cart(31.29), subtotal: 31.29, shipping: 6.99, tax: 2.58, total: 40.86 };
    m.patchOrder(o.id, (x) => Object.assign(x, { status: "placing", cart: c, cartVersion: 1, approved: { version: 1, total: 40.86, by: "t", at: m.now() } }));
    fake.next = { status: "failed", summary: "stopped" };
    await m.runPhase(o.id, "place");
    const task = fake.specs[0].task;
    expect(task).toContain("Items subtotal $31.29, plus shipping $6.99 and tax $2.58. Order total $40.86.");
    expect(task).toContain("The cart page may show only the items subtotal ($31.29)");
    expect(task).toContain("Never change quantities to make a page show $40.86.");
    expect(task).toMatch(/If they match, change nothing/);
  });

  it("works out the subtotal from the lines when the cart didn't report one", async () => {
    const m = await load();
    const o = await approvedOrder(m, 12.49);
    fake.next = { status: "failed", summary: "stopped" };
    await m.runPhase(o.id, "place");
    expect(fake.specs[0].task).toContain("Items subtotal $12.49. Order total $12.49.");
  });

  it("does not count an order as placed if the approval was never used", async () => {
    const m = await load();
    const o = await approvedOrder(m);
    fake.next = { status: "succeeded", confirmation: "CM-99999", clickPlaceOrder: false };
    await m.runPhase(o.id, "place");
    expect(m.getOrder(o.id)!.status).toBe("review");
    expect(m.getOrder(o.id)!.approved).toBeUndefined();
    expect(lastMessage(m)).toMatch(/didn't place the order/);
  });

  it("goes back to review, approval dropped, when placing fails", async () => {
    const m = await load();
    const o = await approvedOrder(m);
    fake.next = { status: "failed", summary: "The cart total was $14.99, not $12.49." };
    await m.runPhase(o.id, "place");
    expect(m.getOrder(o.id)!.status).toBe("review");
    expect(m.getOrder(o.id)!.approved).toBeUndefined();
    expect(lastMessage(m)).toMatch(/didn't place the order: The cart total was \$14\.99/);
  });
});

describe("comparing stores", () => {
  // Two stores: a remote one whose payment page names a different payee, and the stand-in.
  function twoStores() {
    process.env.STORE_URL = "https://harbor.example";
    process.env.STORE_NAME = "Harbor Store";
    process.env.STORE_PAYEE = "Harbor Payments";
    process.env.STORE_USERNAME = "tester";
    process.env.STORE_PASSWORD = "pw";
    process.env.STORE2_URL = "standin";
  }
  const at = (store: string, storeId: string, total: number) => ({ ...cart(total), store, storeId });

  it("builds at every store, each on its own saved profile, and picks the cheapest", async () => {
    twoStores();
    const m = await load();
    const o = m.createOrder("paper towels");
    fake.byStore = {
      "harbor-store": { status: "succeeded", cart: at("Harbor Store", "harbor-store", 23.08) },
      "corner-market": { status: "succeeded", cart: at("Corner Market", "corner-market", 18.48) },
    };
    await m.runPhase(o.id, "build");
    expect(fake.specs.map((s) => [s.key, s.profileKey, s.persist])).toEqual([
      ["shop.build:harbor-store", "store-harbor-store", true],
      ["shop.build:corner-market", "store-corner-market", true],
    ]);
    const order = m.getOrder(o.id)!;
    expect(order).toMatchObject({ status: "review", storeId: "corner-market", cartVersion: 1, cart: { total: 18.48 } });
    expect(order.quotes).toHaveLength(2);
    expect(order.runIds).toHaveLength(2);
    expect(lastMessage(m)).toMatch(
      /Compared 2 stores[\s\S]*A\) Harbor Store: \$23\.08\n[\s\S]*B\) Corner Market: \$18\.48 \(best price\) ← this cart[\s\S]*Reply "yes"[\s\S]*use Harbor Store/,
    );
  });

  it("prefers a complete cart over a cheaper one that is missing items", async () => {
    twoStores();
    const m = await load();
    const o = m.createOrder("paper towels and milk");
    fake.byStore = {
      "harbor-store": { status: "succeeded", cart: at("Harbor Store", "harbor-store", 23.08) },
      "corner-market": { status: "failed", summary: "Milk isn't sold here.", cart: at("Corner Market", "corner-market", 18.48) },
    };
    await m.runPhase(o.id, "build");
    expect(m.getOrder(o.id)).toMatchObject({ storeId: "harbor-store", cart: { total: 23.08 } });
    expect(lastMessage(m)).toMatch(/B\) Corner Market: \$18\.48 ⚠️ Milk isn't sold here\./);
  });

  it("still shows the other store when one store's run never started", async () => {
    twoStores();
    const m = await load();
    const o = m.createOrder("paper towels");
    fake.byStore = {
      "harbor-store": { status: "failed", throws: "Notte is down" },
      "corner-market": { status: "succeeded", cart: at("Corner Market", "corner-market", 18.48) },
    };
    await m.runPhase(o.id, "build");
    expect(m.getOrder(o.id)).toMatchObject({ status: "review", storeId: "corner-market" });
    expect(lastMessage(m)).toMatch(/A\) Harbor Store: no cart ⚠️ Notte is down/);
  });

  it("pays the chosen store's payee, and passes on a confirmation without an order number", async () => {
    twoStores();
    const m = await load();
    const o = m.createOrder("paper towels");
    m.patchOrder(o.id, (x) =>
      Object.assign(x, {
        status: "placing",
        storeId: "harbor-store",
        cart: at("Harbor Store", "harbor-store", 23.08),
        cartVersion: 1,
        approved: { version: 1, total: 23.08, by: "photon:+1555", at: m.now() },
      }),
    );
    fake.next = { status: "succeeded", confirmationText: "Payment sent", clickPlaceOrder: true };
    await m.runPhase(o.id, "place");
    expect(fake.specs[0]).toMatchObject({ key: "shop.place:harbor-store", startUrl: "https://harbor.example/cart" });
    expect(fake.specs[0].task).toMatch(/only allowed for exactly \$23\.08 to Harbor Payments/);
    expect(m.read().approvals[0]).toMatchObject({ payee: "Harbor Payments", amountUsd: 23.08, used: true });
    expect(m.getOrder(o.id)!.status).toBe("placed");
    expect(lastMessage(m)).toBe('✅ Order placed at Harbor Store. Total $23.08. The store says: "Payment sent".');
  });
});
