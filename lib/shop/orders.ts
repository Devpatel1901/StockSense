// Restock orders: one record per shopping request, moved through its states by the router (lib/inbound.ts)
// and by the end of each agent phase (lib/shop/phases.ts).
import { read, update, id, now, type Cart, type Order, type OrderStatus, type Quote } from "../store";
import { config, type StoreConfig } from "../config";

/** States in which an order still needs something from the agent or the human. */
export const ACTIVE: OrderStatus[] = ["building", "review", "editing", "placing"];

export function getOrder(orderId: string): Order | undefined {
  return read().orders.find((o) => o.id === orderId);
}

/** The order the user is talking about: their latest one that isn't finished. */
export function activeOrder(userId = "me"): Order | undefined {
  return read().orders.filter((o) => o.userId === userId && ACTIVE.includes(o.status)).at(-1);
}

export function createOrder(request: string, userId = "me"): Order {
  const order: Order = { id: id("ord"), userId, request, edits: [], status: "building", cartVersion: 0, runIds: [], createdAt: now(), updatedAt: now() };
  update((db) => void db.orders.push(order));
  return order;
}

/** Change an order in place. Returns the updated order. */
export function patchOrder(orderId: string, change: (o: Order) => void): Order {
  return update((db) => {
    const o = db.orders.find((x) => x.id === orderId);
    if (!o) throw new Error(`Unknown order ${orderId}`);
    change(o);
    o.updatedAt = now();
    return o;
  });
}

/** The store an order is at: the one picked after the comparison (or by the user), else the first configured. */
export function storeFor(order: Pick<Order, "storeId"> | undefined): StoreConfig {
  return config.stores.find((s) => s.id === order?.storeId) ?? config.stores[0];
}

/** "use corner market", "go with B": the store a reply names, among the stores that quoted this order. */
export function findQuote(order: Order, name: string): Quote | undefined {
  const quotes = order.quotes ?? [];
  const n = name.trim().toLowerCase().replace(/^the /, "").replace(/ (store|one)$/, "");
  if (/^[a-z]$/.test(n)) return quotes[n.charCodeAt(0) - 97];
  return quotes.find((q) => q.store.toLowerCase() === n || q.storeId === n) ?? quotes.find((q) => n.length >= 3 && q.store.toLowerCase().includes(n));
}

/** Make another store's cart the one to approve. A new version: an earlier "yes" can't carry over. */
export function switchStore(orderId: string, quote: Quote): Order {
  return patchOrder(orderId, (o) => {
    o.storeId = quote.storeId;
    o.cart = quote.cart;
    o.cartVersion += 1;
    o.approved = undefined;
    o.error = quote.complete ? undefined : quote.error;
  });
}

/** The cheapest store that has everything; if none does, the cheapest partial cart. */
export function bestQuote(quotes: Quote[]): Quote | undefined {
  const withCart = quotes.filter((q) => q.cart?.lines.length);
  const byTotal = (a: Quote, b: Quote) => a.cart!.total - b.cart!.total;
  return withCart.filter((q) => q.complete).sort(byTotal)[0] ?? withCart.sort(byTotal)[0];
}

const money = (n: number) => `$${n.toFixed(2)}`;

/** How to name an order in chat: what was asked for, or for a restock order, the needs it covers. */
export function orderLabel(order: Order): string {
  return order.restock ? `your usual (${order.restock.items.map((n) => n.need).join(", ")})` : `"${order.request}"`;
}
const short = (s: string, n = 140) => (s.length > n ? `${s.slice(0, n - 1)}…` : s);

/** Every store's total side by side, then the picked cart to approve. Used when more than one store quoted. */
export function compareMessage(order: Order): string {
  const quotes = order.quotes ?? [];
  const letter = (i: number) => String.fromCharCode(65 + i);
  const best = bestQuote(quotes);
  const rows = quotes.map((q, i) => {
    const total = q.cart?.lines.length ? money(q.cart.total) : "no cart";
    const picked = (q === best ? " (best price)" : "") + (q.storeId === order.storeId ? " ← this cart" : "");
    const problem = q.complete ? "" : ` ⚠️ ${short(q.error ?? "may be missing items")}`;
    return `${letter(i)}) ${q.store}: ${total}${picked}${problem}`;
  });
  const others = quotes.filter((q) => q.storeId !== order.storeId && q.cart?.lines.length);
  return [
    `🔎 Compared ${quotes.length} stores for ${orderLabel(order)}:`,
    ...rows,
    "",
    cartMessage(order),
    ...(others.length ? [`Or reply "use ${others[0].store}" to buy there instead.`] : []),
  ].join("\n");
}

/** One cart as plain lines, for prompts and for the approval check. */
export function cartLines(cart: Cart): string {
  return cart.lines.map((l, i) => `${i + 1}. ${l.name}${l.size ? ` ${l.size}` : ""} × ${l.qty} — ${money(l.lineTotal)}`).join("\n");
}

/** The cart as the user sees it in iMessage / WhatsApp / email. */
export function cartMessage(order: Order): string {
  const cart = order.cart;
  if (!cart?.lines.length) return `Your cart at ${cart?.store ?? "the store"} is empty.${cart?.notes ? `\nNote: ${cart.notes}` : ""}`;
  const costs = [
    cart.subtotal !== undefined ? `Subtotal ${money(cart.subtotal)}` : undefined,
    cart.shipping !== undefined ? `Shipping ${cart.shipping === 0 ? "free" : money(cart.shipping)}` : undefined,
    cart.tax !== undefined ? `Tax ${money(cart.tax)}` : undefined,
    `Total ${money(cart.total)}`,
  ].filter(Boolean);
  return [
    `🛒 Your cart at ${cart.store} (v${order.cartVersion})`,
    cartLines(cart),
    costs.join(" · "),
    ...(cart.notes ? [`Note: ${cart.notes}`] : []),
    `Reply "yes" to place the order, tell me what to change, or "cancel".`,
  ].join("\n");
}

/** "status" when nothing is in progress: say so, then mention the last order so it isn't mistaken for a current one. */
export function idleMessage(last: Order | undefined): string {
  const idle = `No order in progress. Tell me what you need, e.g. "paper towels and milk".`;
  if (!last) return idle;
  const day = new Date(last.updatedAt).toLocaleDateString("en-US", { month: "short", day: "numeric" });
  return `${idle}\n\nYour last order (${day}): ${statusMessage(last)}`;
}

export function statusMessage(order: Order | undefined): string {
  if (!order) return idleMessage(undefined);
  switch (order.status) {
    case "building":
      return `I'm building your cart for ${orderLabel(order)}. I'll send it when it's ready.`;
    case "editing":
      return `I'm changing your cart ("${order.edits.at(-1)}"). I'll send the new version.`;
    case "review":
      return `Waiting for you:\n${cartMessage(order)}`;
    case "placing":
      return `I'm placing your order for ${money(order.approved?.total ?? order.cart?.total ?? 0)}.`;
    case "placed":
      // The cart names the store it came from; older orders don't record a store id.
      return `Order placed at ${order.cart?.store ?? storeFor(order).name}${order.confirmation ? ` (#${order.confirmation})` : ""} for ${money(order.approved?.total ?? order.cart?.total ?? 0)}.`;
    case "cancelled":
      return "That order was cancelled. Nothing was bought.";
    case "failed":
      return `That order failed: ${order.error ?? "unknown error"}.`;
  }
}
