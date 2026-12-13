// Backtest the buying-pattern prediction: hide each of the last orders, predict it from the ones before,
// and compare with what was really bought. Prints precision / recall per order and for a few thresholds,
// so a change to lib/shop/predict.ts (or to the thresholds) can be judged by a number.
//
//   npm run restock:eval              on the saved order history (npm run restock reads it)
//   npm run restock:eval -- --fixture on the store's ten built-in orders (no browser, no model)
import { config } from "../lib/config";
import { pastOrders } from "../lib/shop/history";
import { classifyProducts } from "../lib/shop/needs";
import { backtest } from "../lib/shop/predict";
import { harborNeeds, harborOrders } from "../tests/fixtures/harbor-orders";

const fixture = process.argv.includes("--fixture");
const orders = fixture ? harborOrders : pastOrders();
if (orders.length < 3) {
  console.error("Need at least 3 past orders. Run `npm run restock` first, or use --fixture.");
  process.exit(1);
}
const needs = fixture ? harborNeeds : await classifyProducts(orders.flatMap((o) => o.items.map((i) => i.name)));

const last = 5;
const main = backtest(orders, needs, { include: config.restock.include, last });
console.log(`Backtest on ${orders.length} orders (${fixture ? "fixture" : "saved history"}), last ${last} hidden one at a time, include ≥ ${config.restock.include}:\n`);
for (const r of main.rows) {
  const missed = r.bought.filter((n) => !r.predicted.includes(n));
  const wrong = r.predicted.filter((n) => !r.bought.includes(n));
  console.log(`  ${r.date} #${r.order}  P ${r.precision.toFixed(2)}  R ${r.recall.toFixed(2)}${wrong.length ? `  extra: ${wrong.join(", ")}` : ""}${missed.length ? `  missed: ${missed.join(", ")}` : ""}`);
}
console.log(`\n  overall  P ${main.precision.toFixed(2)}  R ${main.recall.toFixed(2)}  F1 ${main.f1.toFixed(2)}\n`);

console.log("F1 by threshold (rows) and recency decay (columns):");
const decays = [0.5, 0.7, 0.9];
console.log(`  include  ${decays.map((d) => `decay ${d}`).join("  ")}`);
for (const include of [0.3, 0.4, 0.5, 0.6, 0.7]) {
  const cells = decays.map((decay) => backtest(orders, needs, { include, decay, last }).f1.toFixed(2).padStart(9));
  console.log(`  ≥ ${include.toFixed(1)}   ${cells.join("  ")}${include === config.restock.include ? "   ← current threshold, decay 0.7" : ""}`);
}
process.exit(0);
