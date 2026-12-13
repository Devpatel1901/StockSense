// The household's buying pattern, from past orders. Plain code, no model and no browser: it is unit-tested
// and backtested (npm run restock:eval).
//
// Brands and sizes change from one order to the next (three brands of paper towels in three orders), so the
// pattern is about needs ("paper towels"), not products. lib/shop/needs.ts maps each product to its need and
// says whether it is used up at all: a lamp bought once is not a pattern.
//
//   when: the median gap between orders gives the usual next order date.
//   what: each need's recency-weighted share of recent orders. Order k (0 = latest) weighs decay^k, so a
//         need in the last few orders scores high and one that stopped appearing fades out.
import type { NeedInfo, PastOrder, PredictedNeed, RestockPlan } from "../store";

export type PredictOptions = {
  /** YYYY-MM-DD. Orders after it are ignored (backtests predict "as of" a past day). */
  today: string;
  /** Score a need must reach to go in the cart. */
  include?: number;
  /** Score to be offered as "maybe". */
  maybe?: number;
  /** How much each older order counts, relative to the one after it. */
  decay?: number;
  /** How many recent orders to look at. */
  window?: number;
  /** "Due" = the usual next order is at most this many days away. */
  dueWithinDays?: number;
  /** Need → YYYY-MM-DD: left out until that day (the human removed it from a restock cart). */
  snoozed?: Record<string, string>;
};

export type Prediction = Omit<RestockPlan, "trigger"> & {
  /** The next order is due (see dueWithinDays). */
  due: boolean;
  /** Needs that scored high enough but are snoozed. */
  snoozed: string[];
  /** How many past orders the prediction used. */
  orderCount: number;
};

const DAY = 86_400_000;
const toDay = (iso: string) => Math.round(Date.parse(`${iso}T00:00:00Z`) / DAY);
const fromDay = (d: number) => new Date(d * DAY).toISOString().slice(0, 10);
export const addDays = (iso: string, n: number) => fromDay(toDay(iso) + n);
export const daysBetween = (from: string, to: string) => toDay(to) - toDay(from);
/** "Dec 2" */
export const shortDate = (iso: string) =>
  new Date(`${iso}T12:00:00Z`).toLocaleDateString("en-US", { month: "short", day: "numeric", timeZone: "UTC" });
/** Today's date where the server runs, YYYY-MM-DD. */
export const localDate = (d = new Date()) =>
  `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;

const median = (xs: number[]) => {
  const s = [...xs].sort((a, b) => a - b);
  const m = Math.floor(s.length / 2);
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
};
const round2 = (n: number) => Math.round(n * 100) / 100;

export const productKey = (name: string) => name.trim().replace(/\s+/g, " ").toLowerCase();
/** A product's need. Unclassified products count as their own need. */
export function needOf(name: string, needs: Record<string, NeedInfo>): NeedInfo {
  return needs[productKey(name)] ?? { need: productKey(name), consumable: true };
}

export function predict(orders: PastOrder[], needs: Record<string, NeedInfo>, opts: PredictOptions): Prediction {
  const include = opts.include ?? 0.6;
  const maybe = opts.maybe ?? 0.4;
  const decay = opts.decay ?? 0.7;
  const today = toDay(opts.today);
  const recent = orders
    .filter((o) => toDay(o.date) <= today)
    .sort((a, b) => b.date.localeCompare(a.date))
    .slice(0, opts.window ?? 10);

  // When: the usual gap between shopping days.
  const days = [...new Set(recent.map((o) => toDay(o.date)))].sort((a, b) => a - b);
  const gaps = days.slice(1).map((d, i) => d - days[i]);
  const cadenceDays = gaps.length ? median(gaps) : undefined;
  const lastOrder = recent[0]?.date;
  const nextOrder = lastOrder && cadenceDays ? addDays(lastOrder, Math.round(cadenceDays)) : undefined;
  const due = nextOrder ? toDay(nextOrder) - today <= (opts.dueWithinDays ?? 2) : false;

  // What: recency-weighted share of orders that had each need. Only orders with something used up count:
  // an order of a lamp and a pan says nothing about how often they buy milk.
  const trips = recent.filter((o) => o.items.some((i) => needOf(i.name, needs).consumable));
  const weights = trips.map((_, k) => decay ** k);
  const totalWeight = weights.reduce((a, b) => a + b, 0);
  const shown = Math.min(4, trips.length); // the reason text talks about the last few orders
  const stats = new Map<string, { weight: number; hits: number; last: { date: string; products: { name: string; qty: number }[] } }>();
  trips.forEach((order, k) => {
    const inOrder = new Map<string, { name: string; qty: number }[]>();
    for (const item of order.items) {
      const info = needOf(item.name, needs);
      if (!info.consumable) continue;
      const products = inOrder.get(info.need) ?? [];
      const same = products.find((p) => productKey(p.name) === productKey(item.name));
      if (same) same.qty += item.qty;
      else products.push({ name: item.name, qty: item.qty });
      inOrder.set(info.need, products);
    }
    for (const [need, products] of inOrder) {
      const s = stats.get(need);
      if (s) {
        s.weight += weights[k];
        if (k < shown) s.hits += 1;
      } else stats.set(need, { weight: weights[k], hits: k < shown ? 1 : 0, last: { date: order.date, products } });
    }
  });

  const all: PredictedNeed[] = [...stats]
    .map(([need, s]) => ({
      need,
      score: round2(s.weight / totalWeight),
      reason: `${shown === 1 ? "in your last order" : `in ${s.hits} of your last ${shown} orders`}, last ${shortDate(s.last.date)}`,
      products: s.last.products,
      lastBought: s.last.date,
    }))
    .sort((a, b) => b.score - a.score || a.need.localeCompare(b.need));
  const isSnoozed = (need: string) => Boolean(opts.snoozed?.[need] && toDay(opts.snoozed[need]) > today);

  return {
    asOf: opts.today,
    items: all.filter((n) => n.score >= include && !isSnoozed(n.need)),
    maybe: all.filter((n) => n.score >= maybe && n.score < include && !isSnoozed(n.need)),
    snoozed: all.filter((n) => n.score >= maybe && isSnoozed(n.need)).map((n) => n.need),
    cadenceDays,
    lastOrder,
    nextOrder,
    due,
    orderCount: recent.length,
  };
}

const usual = (n: PredictedNeed) => n.products.map((p) => (p.qty > 1 ? `${p.qty} × ${p.name}` : p.name)).join("; ");

/** The shopping request a restock order builds from: each need with the product bought last time. */
export function restockRequest(items: PredictedNeed[]): string {
  return `Restock the usual: ${items.map((n) => `${n.need} (usually ${usual(n)})`).join(", ")}`;
}

/** The message sent when a restock order starts: what the agent thinks is due, and why. */
export function restockMessage(plan: RestockPlan, storeNames: string): string {
  const when =
    plan.cadenceDays && plan.lastOrder
      ? `You usually shop every ~${Math.round(plan.cadenceDays)} days (last order ${shortDate(plan.lastOrder)}). `
      : "";
  return [
    `🧠 ${when}From your past orders, you're due for:`,
    ...plan.items.map((n) => `• ${n.need}: ${n.reason}`),
    ...(plan.maybe.length ? [`Maybe: ${plan.maybe.map((n) => n.need).join(", ")} (reply "add ${plan.maybe[0].need}" once you see the cart)`] : []),
    "",
    `Building the cart at ${storeNames} now. Nothing is bought until you say "yes".`,
  ].join("\n");
}

/** How a prediction did against what was bought. */
export function scoreFeedback(predicted: string[], bought: string[]) {
  const p = new Set(predicted);
  const b = new Set(bought);
  const kept = [...p].filter((n) => b.has(n));
  return {
    predicted: [...p],
    kept,
    removed: [...p].filter((n) => !b.has(n)),
    added: [...b].filter((n) => !p.has(n)),
    precision: p.size ? round2(kept.length / p.size) : 1,
    recall: b.size ? round2(kept.length / b.size) : 1,
  };
}

export type BacktestRow = { order: string; date: string; predicted: string[]; bought: string[]; precision: number; recall: number };

/**
 * Hide each of the last `last` orders, predict it from the orders before it, and compare with what was bought.
 * Totals are over all items (micro-averaged), so a small order doesn't count as much as a big one.
 */
export function backtest(orders: PastOrder[], needs: Record<string, NeedInfo>, opts: Omit<PredictOptions, "today" | "snoozed"> & { last?: number } = {}) {
  const sorted = [...orders].sort((a, b) => a.date.localeCompare(b.date));
  const rows: BacktestRow[] = [];
  let kept = 0, predictedCount = 0, boughtCount = 0;
  for (const target of sorted.slice(-(opts.last ?? 5))) {
    const before = sorted.filter((o) => o.date < target.date);
    if (before.length < 2) continue;
    const predicted = predict(before, needs, { ...opts, today: target.date }).items.map((n) => n.need);
    const bought = [...new Set(target.items.map((i) => needOf(i.name, needs)).filter((n) => n.consumable).map((n) => n.need))];
    const f = scoreFeedback(predicted, bought);
    kept += f.kept.length;
    predictedCount += predicted.length;
    boughtCount += bought.length;
    rows.push({ order: target.number, date: target.date, predicted, bought, precision: f.precision, recall: f.recall });
  }
  const precision = predictedCount ? round2(kept / predictedCount) : 1;
  const recall = boughtCount ? round2(kept / boughtCount) : 1;
  const f1 = precision + recall ? round2((2 * precision * recall) / (precision + recall)) : 0;
  return { rows, precision, recall, f1 };
}
