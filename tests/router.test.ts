import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

beforeEach(() => {
  vi.resetModules();
  process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "hb-router-"));
  process.env.PHOTON_MOCK = "1";
  process.env.PRIMITIVE_MOCK = "1";
  process.env.MAX_PER_PAYMENT_USD = "100";
  process.env.MAX_DAILY_USD = "200";
  process.env.STORE_NAME = "Corner Market";
});

const cart = (total: number) => ({
  store: "Corner Market",
  lines: [{ name: "Morning Ritual Ground Coffee", size: "12 oz", qty: 2, unitPrice: total / 2, lineTotal: total }],
  total,
});

async function setup(intent: string = "new_order") {
  const inbound = await import("@/lib/inbound");
  const orders = await import("@/lib/shop/orders");
  const classify = vi.fn(async () => intent as never);
  const startPhase = vi.fn();
  const say = (text: string) => inbound.handleInboundText(text, "test", { classify, startPhase });
  /** Pretend the build phase finished with this cart. */
  const cartReady = (orderId: string, total = 17.98) =>
    orders.patchOrder(orderId, (o) => {
      o.status = "review";
      o.cart = cart(total);
      o.cartVersion += 1;
    });
  const { read } = await import("@/lib/store");
  return { ...inbound, ...orders, read, classify, startPhase, say, cartReady };
}

describe("quick intents (no model call)", () => {
  it("recognises status, help and a bare cancel", async () => {
    const { quickIntent } = await setup();
    expect(quickIntent("status", undefined)).toBe("status");
    expect(quickIntent("hi", undefined)).toBe("help");
    expect(quickIntent("cancel", undefined)).toBe("cancel");
    expect(quickIntent("Cancel the order.", undefined)).toBe("cancel");
  });
  it("leaves 'cancel the towels' to the model: it's a change, not a cancelled order", async () => {
    const { quickIntent } = await setup();
    expect(quickIntent("cancel the towels", undefined)).toBeUndefined();
  });
  it("only a plain yes approves, and only when a cart is waiting", async () => {
    const { quickIntent, createOrder, cartReady, activeOrder } = await setup();
    expect(quickIntent("yes", undefined)).toBe("status");
    const o = createOrder("coffee");
    expect(quickIntent("yes", activeOrder())).toBe("status");
    cartReady(o.id);
    expect(quickIntent("Yes!", activeOrder())).toBe("approve");
    expect(quickIntent("go ahead", activeOrder())).toBe("approve");
    expect(quickIntent("yes but remove the towels", activeOrder())).toBeUndefined();
  });
});

describe("an order from request to purchase", () => {
  it("starts building a cart for a new request", async () => {
    const { say, startPhase, activeOrder } = await setup("new_order");
    expect(await say("2 bags of coffee and paper towels")).toMatch(/filling a cart at Corner Market/);
    const o = activeOrder()!;
    expect(o).toMatchObject({ status: "building", request: "2 bags of coffee and paper towels", cartVersion: 0 });
    expect(startPhase).toHaveBeenCalledWith(o.id, "build");
  });

  it("doesn't approve anything while the cart is still being built", async () => {
    const { say, startPhase } = await setup("new_order");
    await say("coffee");
    expect(await say("yes")).toMatch(/building your cart/);
    expect(startPhase).toHaveBeenCalledTimes(1);
  });

  it("applies a change to a waiting cart", async () => {
    const { say, startPhase, cartReady, activeOrder, classify } = await setup("new_order");
    await say("coffee");
    cartReady(activeOrder()!.id);
    classify.mockResolvedValueOnce("edit_cart" as never);
    expect(await say("make it 1 bag")).toMatch(/Updating your cart/);
    expect(activeOrder()).toMatchObject({ status: "editing", edits: ["make it 1 bag"] });
    expect(startPhase).toHaveBeenLastCalledWith(activeOrder()!.id, "edit");
  });

  it("places the order on a plain yes, pinned to that cart version and total", async () => {
    const { say, startPhase, cartReady, activeOrder } = await setup("new_order");
    await say("coffee");
    cartReady(activeOrder()!.id, 17.98);
    expect(await say("yes")).toMatch(/Placing your order at Corner Market for \$17\.98/);
    expect(activeOrder()).toMatchObject({ status: "placing", approved: { version: 1, total: 17.98, by: "test" } });
    expect(startPhase).toHaveBeenLastCalledWith(activeOrder()!.id, "place");
  });

  it("asks for a plain yes when the model thinks it's an approval", async () => {
    const { say, startPhase, cartReady, activeOrder, classify } = await setup("new_order");
    await say("coffee");
    cartReady(activeOrder()!.id);
    classify.mockResolvedValueOnce("needs_yes" as never);
    expect(await say("that all looks lovely, thank you, please proceed")).toMatch(/reply "yes"/);
    expect(activeOrder()!.status).toBe("review");
    expect(startPhase).toHaveBeenCalledTimes(1);
  });

  it("refuses an order over the spend limit without starting a run", async () => {
    const { say, startPhase, cartReady, activeOrder } = await setup("new_order");
    await say("dog food");
    cartReady(activeOrder()!.id, 150);
    expect(await say("yes")).toMatch(/can't place this order: .*per-payment limit/);
    expect(activeOrder()!.status).toBe("review");
    expect(startPhase).toHaveBeenCalledTimes(1);
  });

  it("cancels a waiting cart, but not one that's being placed", async () => {
    const { say, cartReady, activeOrder, read } = await setup("new_order");
    await say("coffee");
    const id = activeOrder()!.id;
    cartReady(id);
    await say("yes");
    expect(await say("cancel")).toMatch(/Too late/);
    expect(activeOrder()!.status).toBe("placing");

    const { patchOrder } = await import("@/lib/shop/orders");
    patchOrder(id, (o) => void (o.status = "review"));
    expect(await say("cancel")).toMatch(/Cancelled/);
    expect(read().orders.find((o) => o.id === id)!.status).toBe("cancelled");
  });

  it("won't start a second order while one is open", async () => {
    const { say, startPhase } = await setup("new_order");
    await say("coffee");
    expect(await say("also order a new laptop")).toMatch(/already have an order in progress/);
    expect(startPhase).toHaveBeenCalledTimes(1);
  });

  it("reports status at each stage", async () => {
    const { say, cartReady, activeOrder } = await setup("new_order");
    expect(await say("status")).toMatch(/No order in progress/);
    await say("coffee");
    cartReady(activeOrder()!.id);
    const s = await say("status");
    expect(s).toMatch(/Your cart at Corner Market \(v1\)/);
    expect(s).toMatch(/Total \$17\.98/);
  });
});

describe("switching store after a comparison", () => {
  async function compared() {
    process.env.STORE_URL = "https://harbor.example";
    process.env.STORE_NAME = "Harbor Store";
    process.env.STORE2_URL = "standin";
    const t = await setup("edit_cart");
    const o = t.createOrder("coffee");
    t.patchOrder(o.id, (x) => {
      x.status = "review";
      x.quotes = [
        { storeId: "harbor-store", store: "Harbor Store", complete: true, cart: { ...cart(20), store: "Harbor Store", storeId: "harbor-store" } },
        { storeId: "corner-market", store: "Corner Market", complete: true, cart: { ...cart(17.98), storeId: "corner-market" } },
      ];
      x.storeId = "corner-market";
      x.cart = x.quotes[1].cart;
      x.cartVersion = 1;
    });
    return { ...t, orderId: o.id };
  }
  afterEach(() => {
    for (const k of ["STORE_URL", "STORE_NAME", "STORE2_URL"]) delete process.env[k];
  });

  it('"use Harbor Store" makes that cart the one to approve, as a new version', async () => {
    const t = await compared();
    expect(await t.say("use harbor store")).toMatch(/Your cart at Harbor Store \(v2\)/);
    expect(t.getOrder(t.orderId)).toMatchObject({ storeId: "harbor-store", cartVersion: 2, cart: { total: 20 } });
    expect(t.classify).not.toHaveBeenCalled();
    // The approval is for that store's payee and total.
    expect(await t.say("yes")).toMatch(/Placing your order at Harbor Store for \$20\.00/);
    expect(t.getOrder(t.orderId)!.approved).toMatchObject({ version: 2, total: 20 });
  });

  it("a letter works too, and 'use the big pack' is a change, not a store", async () => {
    const t = await compared();
    await t.say("go with A");
    expect(t.getOrder(t.orderId)!.storeId).toBe("harbor-store");
    await t.say("use the big pack");
    expect(t.classify).toHaveBeenCalledTimes(1);
    expect(t.startPhase).toHaveBeenCalledWith(t.orderId, "edit");
  });
});

describe("status with nothing in progress", () => {
  it("says so, and names the last order's own store", async () => {
    process.env.STORE_URL = "https://harbor.example";
    process.env.STORE_NAME = "Harbor Store";
    const t = await setup();
    const o = t.createOrder("coffee");
    // An order from before stores were recorded on orders: only its cart names the store.
    t.patchOrder(o.id, (x) => Object.assign(x, { status: "placed", cart: cart(52.47), confirmation: "CM-39894", approved: { version: 1, total: 52.47, by: "t", at: "" } }));
    const reply = await t.say("status");
    expect(reply).toMatch(/^No order in progress\./);
    expect(reply).toMatch(/Your last order \(\w{3} \d+\): Order placed at Corner Market \(#CM-39894\) for \$52\.47\./);
    delete process.env.STORE_URL;
    delete process.env.STORE_NAME;
  });
});

describe("restock from the buying pattern", () => {
  it("recognises the usual, without a model call", async () => {
    const { quickIntent } = await setup();
    for (const t of ["restock", "the usual", "Order my usual", "what do I need?", "What's due"]) expect(quickIntent(t, undefined)).toBe("restock");
    expect(quickIntent("usual brand of coffee", undefined)).toBeUndefined();
  });

  it("starts working out the usual order when nothing is in progress", async () => {
    process.env.STORE_URL = "https://harbor.example";
    process.env.STORE_NAME = "Harbor Store";
    const t = await setup();
    const startRestock = vi.fn(() => true);
    const reply = await t.handleInboundText("the usual", "test", { classify: t.classify, startPhase: t.startPhase, startRestock });
    expect(reply).toMatch(/^🧠 Checking your past orders at Harbor Store/);
    expect(startRestock).toHaveBeenCalledTimes(1);
    expect(t.classify).not.toHaveBeenCalled();
    startRestock.mockReturnValue(false);
    expect(await t.handleInboundText("restock", "test", { classify: t.classify, startPhase: t.startPhase, startRestock })).toMatch(/already working out/);
    t.createOrder("coffee");
    expect(await t.handleInboundText("restock", "test", { classify: t.classify, startPhase: t.startPhase, startRestock })).toMatch(/already have an order in progress/);
    expect(startRestock).toHaveBeenCalledTimes(2);
    delete process.env.STORE_URL;
    delete process.env.STORE_NAME;
  });

  it("says so when no store has an order history page", async () => {
    const t = await setup();
    const startRestock = vi.fn(() => true);
    expect(await t.handleInboundText("restock", "test", { classify: t.classify, startPhase: t.startPhase, startRestock })).toMatch(/don't know where your past orders are/);
    expect(startRestock).not.toHaveBeenCalled();
  });
});
