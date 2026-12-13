// What the agent thinks the household is due for, from the store's past orders.
//
//   npm run restock              read the order history if the saved copy is old, then print the prediction
//   npm run restock -- --refresh read the order history in the browser now
//   npm run restock -- --build   start the restock order too (as if you texted "the usual") and wait for the cart
import { config } from "../lib/config";
import { pastOrders, refreshHistory, savedHistory } from "../lib/shop/history";
import { currentPrediction, historyStore, restock } from "../lib/shop/restock";
import { runPhase } from "../lib/shop/phases";
import { localDate, shortDate } from "../lib/shop/predict";

const args = process.argv.slice(2);
const store = historyStore();
if (!store) {
  console.error("No store with an order history page. Set STORE_URL (and STORE_HISTORY_URL if it isn't /account/orders), or RESTOCK_STORE.");
  process.exit(1);
}

if (args.includes("--build")) {
  let pending: Promise<unknown> = Promise.resolve();
  const r = await restock("chat", {
    startPhase: (orderId, phase) => void (pending = runPhase(orderId, phase)),
    refresh: (s) => refreshHistory(s),
    today: () => localDate(),
  }, { refresh: args.includes("--refresh") });
  console.log(r.reason);
  await pending;
  console.log("Done. The cart was sent to your chat; see the Messages panel or `npm run chat`.");
  process.exit(0);
}

const saved = savedHistory(store.id);
const stale = !saved || (Date.now() - Date.parse(saved.fetchedAt)) / 3_600_000 >= config.restock.historyMaxAgeHours;
if (args.includes("--refresh") || stale) {
  console.log(`Reading past orders at ${store.name} in the browser…`);
  const r = await refreshHistory(store, { onStart: (run) => run.viewerUrl && console.log(`Watch: ${run.viewerUrl}`) });
  console.log(r.history ? `Read ${r.history.orders.length} orders.` : `Couldn't read them: ${r.error}`);
}

const orders = pastOrders();
if (!orders.length) {
  console.error("No past orders yet.");
  process.exit(1);
}
const p = await currentPrediction();
console.log(`\n${p.orderCount} past orders. You shop every ~${p.cadenceDays ?? "?"} days; last ${p.lastOrder ? shortDate(p.lastOrder) : "?"}, next around ${p.nextOrder ? shortDate(p.nextOrder) : "?"}${p.due ? " (due)" : ""}.`);
console.log(`\nIn the cart (score ≥ ${config.restock.include}):`);
for (const n of p.items) console.log(`  ${n.score.toFixed(2)}  ${n.need.padEnd(16)} ${n.reason} → ${n.products.map((x) => x.name).join("; ")}`);
console.log(`Maybe (≥ ${config.restock.maybe}):`);
for (const n of p.maybe) console.log(`  ${n.score.toFixed(2)}  ${n.need.padEnd(16)} ${n.reason}`);
if (p.snoozed.length) console.log(`Skipped this time: ${p.snoozed.join(", ")}`);
process.exit(0);
