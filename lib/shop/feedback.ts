// What the human did with a restock cart is the label for the prediction that built it. When they approve,
// compare the needs the agent predicted with the needs in the cart they said yes to:
//   kept     predicted and bought
//   removed  predicted, taken out by the human → left out of the next restock (one cycle)
//   added    bought but not predicted
// precision = kept / predicted and recall = kept / bought go to the local db and to a traceroot trace in the
// order's session, next to the build, edit and place traces.
import { update, now, type Order, type RestockFeedback } from "../store";
import { initTracing, observe, updateCurrentTrace, flushTraces } from "../tracing";
import { classifyProducts, type Classifier } from "./needs";
import { addDays, localDate, needOf, scoreFeedback } from "./predict";

export async function recordRestockFeedback(order: Order, classify?: Classifier): Promise<RestockFeedback | undefined> {
  if (!order.restock || !order.cart?.lines.length) return undefined;
  const names = order.cart.lines.map((l) => l.name);
  const needs = await classifyProducts(names, classify);
  const bought = [...new Set(names.map((n) => needOf(n, needs)).filter((n) => n.consumable).map((n) => n.need))];
  const feedback: RestockFeedback = { orderId: order.id, at: now(), ...scoreFeedback(order.restock.items.map((n) => n.need), bought) };

  // Skip what they took out until the order after next.
  const until = addDays(localDate(), Math.max(1, Math.round(order.restock.cadenceDays ?? 14)));
  update((db) => {
    const r = (db.restock ??= {});
    r.feedback = [...(r.feedback ?? []).filter((f) => f.orderId !== order.id), feedback].slice(-50);
    r.snoozed = { ...r.snoozed, ...Object.fromEntries(feedback.removed.map((n) => [n, until])) };
  });

  initTracing();
  await observe({ name: "restock.feedback", type: "agent", userId: order.userId, sessionId: order.id }, async () => {
    updateCurrentTrace({
      tags: ["restock.feedback"],
      metadata: {
        orderId: order.id,
        precision: String(feedback.precision),
        recall: String(feedback.recall),
        kept: feedback.kept.join(", "),
        removed: feedback.removed.join(", "),
        added: feedback.added.join(", "),
      },
    });
  });
  await flushTraces();
  return feedback;
}
