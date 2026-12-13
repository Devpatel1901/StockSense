// Restock from the household's buying pattern: read the store's order history, work out what is due, and
// start a normal order for it (build at every store → compare → the human reviews → "yes" → place).
// The agent proposes; nothing is bought without the human's "yes".
//
// Started by "restock" / "the usual" in chat, or once a day by lib/shop/scheduler.ts when an order is due.
import { config, type StoreConfig } from "../config";
import { read, update, type Order, type RestockPlan, type Run } from "../store";
import { initTracing, observe, updateCurrentTrace, flushTraces } from "../tracing";
import { notify } from "../adapters/notify";
import { watchUrl } from "../notte";
import { activeOrder, createOrder, patchOrder } from "./orders";
import { startPhase as startPhaseDefault, type Phase } from "./phases";
import { pastOrders, refreshHistory, savedHistory } from "./history";
import { classifyProducts, savedNeeds, type Classifier } from "./needs";
import { localDate, predict, restockMessage, restockRequest, shortDate, type Prediction } from "./predict";

export type RestockDeps = {
  startPhase: (orderId: string, phase: Phase) => void;
  refresh: (store: StoreConfig) => Promise<{ run?: Run; error?: string }>;
  classify?: Classifier;
  today: () => string;
};
const defaults: RestockDeps = {
  startPhase: startPhaseDefault,
  refresh: (store) =>
    refreshHistory(store, {
      onStart: (r) => {
        if (config.liveViewLinks && r.viewerUrl)
          notify(`👀 Watch me read your past orders at ${store.name} (watch-only):\n${watchUrl(r.viewerUrl)}`).catch(() => {});
      },
    }),
  today: () => localDate(),
};

/** The store whose order history the pattern is learned from. */
export function historyStore(): StoreConfig | undefined {
  return config.stores.find((s) => s.id === config.restock.storeId && s.historyUrl);
}

const storeNames = () => config.stores.map((s) => s.name).join(" and ");
const ageHours = (iso: string) => (Date.now() - Date.parse(iso)) / 3_600_000;

/** Read the order history again if the saved copy is missing or old. A failed read keeps the old copy. */
async function loadHistory(deps: RestockDeps, force = false): Promise<string | undefined> {
  const store = historyStore();
  if (!store) return undefined;
  const saved = savedHistory(store.id);
  if (!force && saved && ageHours(saved.fetchedAt) < config.restock.historyMaxAgeHours) return undefined;
  const r = await deps.refresh(store);
  return r.error && !savedHistory(store.id) ? `I couldn't read your past orders at ${store.name}: ${r.error}` : undefined;
}

/** What is due as of today, from the saved history (no browser). Classifies new products with the model. */
export async function currentPrediction(deps: Pick<RestockDeps, "classify" | "today"> = defaults): Promise<Prediction> {
  const orders = pastOrders();
  const needs = await classifyProducts(orders.flatMap((o) => o.items.map((i) => i.name)), deps.classify);
  return predict(orders, needs, {
    today: deps.today(),
    include: config.restock.include,
    maybe: config.restock.maybe,
    dueWithinDays: config.restock.dueWithinDays,
    snoozed: read().restock?.snoozed,
  });
}

/** For the dashboard: the prediction from saved data only (no browser, no model). */
export function restockSummary() {
  const store = historyStore();
  const saved = store ? savedHistory(store.id) : undefined;
  const orders = pastOrders();
  const p = orders.length
    ? predict(orders, savedNeeds(), {
        today: localDate(),
        include: config.restock.include,
        maybe: config.restock.maybe,
        dueWithinDays: config.restock.dueWithinDays,
        snoozed: read().restock?.snoozed,
      })
    : undefined;
  return {
    store: store?.name,
    auto: config.restock.auto,
    hour: config.restock.hour,
    fetchedAt: saved?.fetchedAt,
    prediction: p,
    feedback: (read().restock?.feedback ?? []).slice(-5).reverse(),
  };
}

export type RestockResult = { order?: Order; reason: string };

/**
 * Work out what is due and start an order for it. trigger "auto" only starts one when the next order is due;
 * "chat" starts one whenever something scores high enough, and otherwise says why not.
 */
export async function restock(trigger: RestockPlan["trigger"], deps: RestockDeps = defaults, opts: { refresh?: boolean } = {}): Promise<RestockResult> {
  const say = async (text: string, reason = text): Promise<RestockResult> => {
    if (trigger === "chat") await notify(text);
    return { reason };
  };
  if (activeOrder()) return { reason: "an order is already in progress" };

  const failed = await loadHistory(deps, opts.refresh);
  if (failed) return say(failed);
  if (!pastOrders().length) return say(`I don't have any past orders to learn from yet. Tell me what you need, e.g. "paper towels and milk".`);

  const p = await currentPrediction(deps);
  if (trigger === "auto" && !p.due) return { reason: `not due yet (next order around ${p.nextOrder ?? "unknown"})` };
  if (!p.items.length) {
    const maybe = p.maybe.length ? ` Things you buy sometimes: ${p.maybe.map((n) => n.need).join(", ")}.` : "";
    return say(`Nothing you buy regularly looks due right now.${maybe} Tell me what you need and I'll build a cart.`, "nothing due");
  }
  // The human may have started an order while the history was being read.
  if (activeOrder()) return { reason: "an order is already in progress" };

  const plan: RestockPlan = {
    trigger,
    asOf: p.asOf,
    items: p.items,
    maybe: p.maybe,
    cadenceDays: p.cadenceDays,
    lastOrder: p.lastOrder,
    nextOrder: p.nextOrder,
  };
  const order = createOrder(restockRequest(plan.items));
  patchOrder(order.id, (o) => void (o.restock = plan));

  // The prediction is a trace of its own in the order's session: what the agent thought was due, and why.
  initTracing();
  await observe({ name: "restock.predict", type: "agent", userId: order.userId, sessionId: order.id }, async () => {
    updateCurrentTrace({
      tags: ["restock.predict", `trigger:${trigger}`],
      metadata: {
        orderId: order.id,
        orders: String(p.orderCount),
        cadenceDays: String(p.cadenceDays ?? ""),
        nextOrder: p.nextOrder ?? "",
        items: p.items.map((n) => `${n.need} ${n.score}`).join(", "),
        maybe: p.maybe.map((n) => `${n.need} ${n.score}`).join(", "),
        snoozed: p.snoozed.join(", "),
      },
    });
  });
  await flushTraces();

  await notify(restockMessage(plan, storeNames()));
  deps.startPhase(order.id, "build");
  return { order: { ...order, restock: plan }, reason: `started with ${p.items.length} items` };
}

let busy = false;
/** One restock at a time: chat and the daily check share it. Undefined if one was already running. */
async function exclusive<T>(fn: () => Promise<T>): Promise<T | undefined> {
  if (busy) return undefined;
  busy = true;
  try {
    return await fn();
  } finally {
    busy = false;
  }
}

/** Start a restock without waiting. False if one is already being worked out. */
export function startRestock(trigger: RestockPlan["trigger"], deps: RestockDeps = defaults): boolean {
  if (busy) return false;
  exclusive(() => restock(trigger, deps))
    .then((r) => r && console.log(`[restock] ${trigger}: ${r.reason}`))
    .catch(async (e) => {
      const message = e instanceof Error ? e.message : String(e);
      console.error(`[restock] ${trigger} failed:`, message);
      if (trigger === "chat") await notify(`I couldn't work out your usual order (${message}). Tell me what you need instead.`).catch(() => {});
    });
  return true;
}

/** The daily check: once a day, from RESTOCK_HOUR on, start a restock order if one is due. */
export async function dailyCheck(
  at = new Date(),
  run: (t: "auto") => Promise<RestockResult> = async (t) => (await exclusive(() => restock(t))) ?? { reason: "a restock is already being worked out" },
): Promise<string | undefined> {
  if (!config.restock.auto || at.getHours() < config.restock.hour) return undefined;
  const day = localDate(at);
  if (read().restock?.lastAutoCheck === day) return undefined;
  update((db) => void (db.restock = { ...db.restock, lastAutoCheck: day }));
  const r = await run("auto");
  console.log(`[restock] daily check ${shortDate(day)}: ${r.reason}`);
  return r.reason;
}
