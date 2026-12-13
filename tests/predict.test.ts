// The buying pattern, on the ten orders the team's store ships with.
import { describe, expect, it } from "vitest";
import { backtest, predict, restockMessage, restockRequest, scoreFeedback } from "@/lib/shop/predict";
import { harborNeeds, harborOrders } from "./fixtures/harbor-orders";

const asOf = (today: string, extra = {}) => predict(harborOrders, harborNeeds, { today, include: 0.6, maybe: 0.4, ...extra });

describe("predict", () => {
  it("puts the regular groceries in the cart and offers potatoes as maybe", () => {
    const p = asOf("2026-12-13");
    expect(p.items.map((n) => n.need)).toEqual(["bread", "paper towels", "onions", "tomatoes", "eggs", "milk"]);
    expect(p.maybe.map((n) => n.need)).toEqual(["potatoes"]);
    expect(p.items.every((n) => n.score >= 0.6)).toBe(true);
  });

  it("ignores durable goods even when they were bought every couple of weeks", () => {
    const p = asOf("2026-12-13", { include: 0, maybe: 0 });
    const all = [...p.items, ...p.maybe].map((n) => n.need);
    expect(all).not.toEqual(expect.arrayContaining(["daybreak nightstand lamp"]));
    expect(all.some((n) => /\b(lamp|pan|pillows?|whisk|skillet|pot|tongs|spoon set)\b/.test(n))).toBe(false);
  });

  it("explains each need and keeps the products bought last time", () => {
    const [bread, towels] = asOf("2026-12-13").items;
    expect(bread.reason).toBe("in 4 of your last 4 orders, last Dec 2");
    expect(bread.products.map((p) => p.name)).toEqual(["Harbor White Sandwich Bread, 20 oz", "River Bakery French Baguette"]);
    expect(towels).toMatchObject({ need: "paper towels", lastBought: "2026-12-02", products: [{ name: "Harbor Paper Towels, 2 Rolls", qty: 1 }] });
  });

  it("learns the shopping rhythm: every 14 days, next order Dec 16", () => {
    expect(asOf("2026-12-13")).toMatchObject({ cadenceDays: 14, lastOrder: "2026-12-02", nextOrder: "2026-12-16", due: false, orderCount: 10 });
    expect(asOf("2026-12-14", { dueWithinDays: 2 }).due).toBe(true);
    expect(asOf("2026-12-13", { dueWithinDays: 3 }).due).toBe(true);
  });

  it("leaves out a need the human turned down until the snooze ends", () => {
    const snoozed = { milk: "2026-12-20" };
    expect(asOf("2026-12-13", { snoozed }).items.map((n) => n.need)).not.toContain("milk");
    expect(asOf("2026-12-13", { snoozed }).snoozed).toEqual(["milk"]);
    expect(asOf("2026-12-21", { snoozed }).items.map((n) => n.need)).toContain("milk");
  });

  it("only uses orders up to the given day", () => {
    const p = asOf("2026-11-09");
    expect(p.lastOrder).toBe("2026-11-08");
    expect(p.orderCount).toBe(8);
  });

  it("treats products the model hasn't classified as needs of their own", () => {
    const p = predict([{ ...harborOrders[0], items: [{ name: "Mystery Snack", qty: 2 }] }], {}, { today: "2026-12-13" });
    expect(p.items).toMatchObject([{ need: "mystery snack", score: 1, reason: "in your last order, last Dec 2", products: [{ qty: 2 }] }]);
  });
});

describe("messages", () => {
  it("asks for the usual products, by need", () => {
    const p = asOf("2026-12-13");
    expect(restockRequest(p.items.slice(0, 2))).toBe(
      "Restock the usual: bread (usually Harbor White Sandwich Bread, 20 oz; River Bakery French Baguette), paper towels (usually Harbor Paper Towels, 2 Rolls)",
    );
  });

  it("tells the human what is due and why", () => {
    const p = asOf("2026-12-13");
    const text = restockMessage({ ...p, trigger: "chat" }, "Harbor Store and Corner Market");
    expect(text).toMatch(/^🧠 You usually shop every ~14 days \(last order Dec 2\)\. From your past orders, you're due for:/);
    expect(text).toContain("• paper towels: in 3 of your last 4 orders, last Dec 2");
    expect(text).toContain('Maybe: potatoes (reply "add potatoes" once you see the cart)');
    expect(text).toContain('Nothing is bought until you say "yes".');
  });
});

describe("scoring", () => {
  it("scores a prediction against what was bought", () => {
    expect(scoreFeedback(["bread", "milk", "eggs"], ["bread", "eggs", "potatoes"])).toEqual({
      predicted: ["bread", "milk", "eggs"],
      kept: ["bread", "eggs"],
      removed: ["milk"],
      added: ["potatoes"],
      precision: 0.67,
      recall: 0.67,
    });
  });

  it("backtests by hiding each recent order in turn", () => {
    const b = backtest(harborOrders, harborNeeds, { include: 0.3, last: 5 });
    expect(b.rows.map((r) => r.date)).toEqual(["2026-10-11", "2026-10-25", "2026-11-08", "2026-11-21", "2026-12-02"]);
    // The latest order is predicted from the nine before it: most of its groceries were expected.
    const last = b.rows.at(-1)!;
    expect(last.recall).toBeGreaterThan(0.5);
    expect(b.f1).toBeGreaterThan(0.4);
    for (const r of b.rows) expect(r.bought.some((n) => /lamp|pan|pillow/.test(n))).toBe(false);
  });
});
