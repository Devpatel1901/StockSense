// Restock from the buying pattern: order history in, a normal order out. The browser and the model are fakes.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { harborNeeds, harborOrders } from "./fixtures/harbor-orders";

beforeEach(() => {
  vi.resetModules();
  process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "hb-restock-"));
  process.env.PHOTON_MOCK = "1";
  process.env.PRIMITIVE_MOCK = "1";
  process.env.STORE_URL = "https://harbor.test";
  process.env.STORE_NAME = "Harbor Store";
  delete process.env.STORE2_URL;
  delete process.env.RESTOCK_AUTO;
  delete process.env.RESTOCK_HOUR;
});

const noModel = async () => {
  throw new Error("the model should not be asked");
};

async function load({ history = true, fetchedAt = new Date().toISOString(), needs = true } = {}) {
  const store = await import("@/lib/store");
  store.update((db) => {
    if (history) db.histories = [{ storeId: "harbor-store", store: "Harbor Store", fetchedAt, orders: harborOrders }];
    if (needs) db.needs = harborNeeds;
  });
  const restock = await import("@/lib/shop/restock");
  const orders = await import("@/lib/shop/orders");
  const startPhase = vi.fn();
  const refresh = vi.fn(async () => ({ error: "the store was down" }));
  const deps = { startPhase, refresh, classify: noModel, today: () => "2026-12-13" };
  const said = () => store.read().messages.filter((m) => m.direction === "out").map((m) => m.text);
  return { ...store, ...restock, ...orders, startPhase, refresh, deps, said };
}

describe("restock", () => {
  it("starts an order for what is due and explains why", async () => {
    const m = await load();
    const r = await m.restock("chat", m.deps);
    expect(r.order?.restock?.items.map((n) => n.need)).toEqual(["bread", "paper towels", "onions", "tomatoes", "eggs", "milk"]);
    const order = m.getOrder(r.order!.id)!;
    expect(order).toMatchObject({ status: "building", restock: { trigger: "chat", maybe: [{ need: "potatoes" }], nextOrder: "2026-12-16" } });
    expect(order.request).toMatch(/^Restock the usual: bread \(usually Harbor White Sandwich Bread, 20 oz; River Bakery French Baguette\), paper towels/);
    expect(m.startPhase).toHaveBeenCalledWith(order.id, "build");
    expect(m.said().at(-1)).toMatch(/^🧠 You usually shop every ~14 days[\s\S]*• bread: in 4 of your last 4 orders[\s\S]*Maybe: potatoes/);
    // The saved history was fresh: no browser run.
    expect(m.refresh).not.toHaveBeenCalled();
    expect(m.orderLabel(order)).toBe("your usual (bread, paper towels, onions, tomatoes, eggs, milk)");
  });

  it("the daily check waits until the next order is due", async () => {
    const m = await load();
    const early = await m.restock("auto", m.deps);
    expect(early).toEqual({ reason: "not due yet (next order around 2026-12-16)" });
    expect(m.read().orders).toHaveLength(0);
    expect(m.said()).toHaveLength(0);
    const due = await m.restock("auto", { ...m.deps, today: () => "2026-12-14" });
    expect(due.order?.restock?.trigger).toBe("auto");
  });

  it("does nothing while another order is in progress", async () => {
    const m = await load();
    m.createOrder("coffee");
    expect(await m.restock("chat", m.deps)).toEqual({ reason: "an order is already in progress" });
    expect(m.startPhase).not.toHaveBeenCalled();
  });

  it("reads the order history again when the saved copy is old, and says so if it can't", async () => {
    const m = await load({ history: false });
    const r = await m.restock("chat", m.deps);
    expect(m.refresh).toHaveBeenCalledTimes(1);
    expect(r.order).toBeUndefined();
    expect(m.said().at(-1)).toBe("I couldn't read your past orders at Harbor Store: the store was down");
  });

  it("falls back to the old copy if reading it again fails", async () => {
    const m = await load({ fetchedAt: "2026-12-01T00:00:00Z" });
    const r = await m.restock("chat", m.deps);
    expect(m.refresh).toHaveBeenCalledTimes(1);
    expect(r.order).toBeDefined();
  });

  it("leaves out needs the human turned down last time", async () => {
    const m = await load();
    m.update((db) => void (db.restock = { snoozed: { milk: "2026-12-20", eggs: "2026-12-20" } }));
    const r = await m.restock("chat", m.deps);
    expect(r.order?.restock?.items.map((n) => n.need)).toEqual(["bread", "paper towels", "onions", "tomatoes"]);
  });

  it("asks the model only about products it hasn't seen", async () => {
    const m = await load({ needs: false });
    const classify = vi.fn(async (names: string[]) => Object.fromEntries(names.map((n) => [n, harborNeeds[n]])));
    await m.restock("chat", { ...m.deps, classify });
    expect(classify).toHaveBeenCalledTimes(1);
    expect((classify.mock.calls[0] as unknown as [string[]])[0]).toHaveLength(Object.keys(harborNeeds).length);
    m.update((db) => void (db.orders = []));
    await m.restock("chat", { ...m.deps, classify });
    expect(classify).toHaveBeenCalledTimes(1);
  });
});

describe("daily check", () => {
  it("runs once a day, from RESTOCK_HOUR on", async () => {
    process.env.RESTOCK_HOUR = "9";
    const m = await load();
    const run = vi.fn(async () => ({ reason: "ok" }));
    expect(await m.dailyCheck(new Date(2026, 11, 14, 8, 0), run)).toBeUndefined();
    expect(run).not.toHaveBeenCalled();
    expect(await m.dailyCheck(new Date(2026, 11, 14, 9, 5), run)).toBe("ok");
    expect(await m.dailyCheck(new Date(2026, 11, 14, 17, 0), run)).toBeUndefined();
    expect(await m.dailyCheck(new Date(2026, 11, 15, 9, 5), run)).toBe("ok");
    expect(run).toHaveBeenCalledTimes(2);
  });

  it("is off with RESTOCK_AUTO=0", async () => {
    process.env.RESTOCK_AUTO = "0";
    const m = await load();
    const run = vi.fn(async () => ({ reason: "ok" }));
    expect(await m.dailyCheck(new Date(2026, 11, 14, 12, 0), run)).toBeUndefined();
    expect(run).not.toHaveBeenCalled();
  });
});

describe("feedback", () => {
  it("scores the prediction against the approved cart and skips what was removed", async () => {
    const m = await load();
    const { recordRestockFeedback } = await import("@/lib/shop/feedback");
    const { order } = await m.restock("chat", m.deps);
    const o = m.patchOrder(order!.id, (o) => {
      o.restock!.items = o.restock!.items.filter((n) => ["bread", "milk", "eggs"].includes(n.need));
      o.cart = {
        store: "Harbor Store",
        lines: [
          { name: "Harbor White Sandwich Bread, 20 oz", qty: 1, unitPrice: 1.68, lineTotal: 1.68 },
          { name: "Field & Pantry Large Eggs, 12 Count", qty: 1, unitPrice: 2.79, lineTotal: 2.79 },
          { name: "Sunny Baby Potatoes, 1.5 lb", qty: 1, unitPrice: 3.49, lineTotal: 3.49 },
        ],
        total: 7.96,
      };
    });
    const f = await recordRestockFeedback(o, noModel);
    expect(f).toMatchObject({ kept: ["bread", "eggs"], removed: ["milk"], added: ["potatoes"], precision: 0.67, recall: 0.67 });
    expect(m.read().restock?.feedback).toHaveLength(1);
    expect(Object.keys(m.read().restock?.snoozed ?? {})).toEqual(["milk"]);
    // Saying yes again (after a failed purchase) replaces the feedback instead of counting it twice.
    await recordRestockFeedback(o, noModel);
    expect(m.read().restock?.feedback).toHaveLength(1);
  });

  it("ignores orders that weren't a restock", async () => {
    const m = await load();
    const { recordRestockFeedback } = await import("@/lib/shop/feedback");
    expect(await recordRestockFeedback(m.createOrder("coffee"), noModel)).toBeUndefined();
  });
});

describe("order history", () => {
  const page = [
    "Purchase history",
    "Hi, ajoss. 2 orders.",
    "December 2, 2026",
    "Order #20048291",
    "Delivered",
    "$40.12",
    "Harbor Paper Towels, 2 Rolls",
    "Qty 1",
    "$5.97",
    "Field & Pantry Whole Milk, 1 Gallon",
    "Qty 2",
    "November 21, 2026",
    "Order #20048110",
    "Stone Oven Sourdough Loaf",
    "Qty 1",
  ].join("\n");
  const store = { id: "harbor-store", name: "Harbor Store" };

  it("keeps only orders and products that are on the page", async () => {
    const { checkOrders } = await import("@/lib/shop/history");
    const { orders, problems } = checkOrders(
      [
        { number: "#20048291", date: "2026-12-02", items: [{ name: "Harbor Paper Towels, 2 Rolls", qty: 1, unitPrice: 5.97 }, { name: "Field & Pantry Whole Milk, 1 Gallon", qty: 2, unitPrice: null }, { name: "Gold Bars", qty: 1, unitPrice: null }] },
        { number: "20048110", date: "2026-11-22", items: [{ name: "Stone Oven Sourdough Loaf", qty: 1, unitPrice: null }] },
        { number: "99999999", date: "2026-11-21", items: [{ name: "Stone Oven Sourdough Loaf", qty: 1, unitPrice: null }] },
      ],
      page,
      store,
    );
    expect(orders).toEqual([
      {
        storeId: "harbor-store",
        store: "Harbor Store",
        number: "20048291",
        date: "2026-12-02",
        items: [{ name: "Harbor Paper Towels, 2 Rolls", qty: 1, unitPrice: 5.97 }, { name: "Field & Pantry Whole Milk, 1 Gallon", qty: 2 }],
        source: "store",
      },
    ]);
    expect(problems).toEqual([
      'Order 20048291: "Gold Bars" is not on the page.',
      "Order 20048110: date 2026-11-22 is not on the page.",
      "Order 99999999 is not on the page.",
    ]);
  });

  it("adds orders this app placed that the store's page doesn't list yet", async () => {
    const m = await load();
    const { pastOrders } = await import("@/lib/shop/history");
    const placed = (confirmation: string, store = "Fresh Mart") => {
      const o = m.createOrder("milk");
      m.patchOrder(o.id, (x) => {
        x.status = "placed";
        x.confirmation = confirmation;
        x.cart = { store, lines: [{ name: "Milk", qty: 1, unitPrice: 3, lineTotal: 3 }], total: 3 };
      });
    };
    placed("FM-1"); // not on the store's page
    placed("#20048291"); // already there
    placed("CM-39894", "Corner Market"); // the stand-in store: a test run, not buying
    const all = pastOrders();
    expect(all).toHaveLength(harborOrders.length + 1);
    expect(all.at(-1)).toMatchObject({ number: "FM-1", store: "Fresh Mart", source: "app", items: [{ name: "Milk", qty: 1 }] });
  });

  it("names the history run, its profile and its read-only task", async () => {
    const { historySpec } = await import("@/lib/shop/history");
    const { config } = await import("@/lib/config");
    const spec = historySpec(config.stores[0], {});
    expect(spec).toMatchObject({ key: "shop.history:harbor-store", traceName: "restock.history", startUrl: "https://harbor.test/account/orders", profileKey: "store-harbor-store", persist: true });
    expect(spec.omitTools).toContain("request_approval");
    expect(spec.task).toMatch(/save_order_history/);
  });
});
