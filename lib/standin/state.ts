// Stand-in store state, kept server-side in its own JSON file. The cart belongs to the signed-in account,
// not to a browser cookie: every agent phase starts a fresh browser, and the cart must survive that.
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { config } from "../config";
import { totals } from "./catalog";

export type StoreOrder = {
  id: string;
  account: string;
  lines: { sku: string; name: string; size: string; qty: number; unitPrice: number; lineTotal: number }[];
  subtotal: number;
  shipping: number;
  total: number;
  placedAt: string;
};
type State = {
  /** Session id → account email. */
  sessions: Record<string, string>;
  /** Account email → cart lines. */
  carts: Record<string, { sku: string; qty: number }[]>;
  orders: StoreOrder[];
};

const file = () => path.resolve(config.dataDir, "standin-store.json");
const empty = (): State => ({ sessions: {}, carts: {}, orders: [] });

export function readState(): State {
  try {
    return { ...empty(), ...JSON.parse(fs.readFileSync(file(), "utf8")) };
  } catch {
    return empty();
  }
}

export function updateState<T>(fn: (s: State) => T): T {
  const s = readState();
  const out = fn(s);
  fs.mkdirSync(path.dirname(file()), { recursive: true });
  const tmp = `${file()}.${process.pid}.${Date.now()}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(s, null, 2));
  fs.renameSync(tmp, file());
  return out;
}

export function resetState() {
  updateState((s) => Object.assign(s, empty()));
}

export const accountFor = (sessionId: string | undefined) => (sessionId ? readState().sessions[sessionId] : undefined);

export function signIn(email: string, password: string): string | undefined {
  if (email.trim().toLowerCase() !== config.standin.username.toLowerCase() || password !== config.standin.password) return undefined;
  const sid = crypto.randomBytes(16).toString("hex");
  updateState((s) => void (s.sessions[sid] = config.standin.username.toLowerCase()));
  return sid;
}

export const cartOf = (account: string) => readState().carts[account] ?? [];

/** Set a line's quantity. 0 removes it. */
export function setQty(account: string, sku: string, qty: number) {
  updateState((s) => {
    const cart = (s.carts[account] ??= []);
    const line = cart.find((l) => l.sku === sku);
    if (qty <= 0) s.carts[account] = cart.filter((l) => l.sku !== sku);
    else if (line) line.qty = qty;
    else cart.push({ sku, qty });
  });
}

export function addToCart(account: string, sku: string, qty: number) {
  const current = cartOf(account).find((l) => l.sku === sku)?.qty ?? 0;
  setQty(account, sku, current + qty);
}

export function placeOrder(account: string): StoreOrder | undefined {
  return updateState((s) => {
    const t = totals(s.carts[account] ?? []);
    if (!t.items.length) return undefined;
    const order: StoreOrder = {
      id: `CM-${crypto.randomInt(10000, 99999)}`,
      account,
      lines: t.items.map((l) => ({ sku: l.sku, name: l.product.name, size: l.product.size, qty: l.qty, unitPrice: l.product.price, lineTotal: l.lineTotal })),
      subtotal: t.subtotal,
      shipping: t.shipping,
      total: t.total,
      placedAt: new Date().toISOString(),
    };
    s.orders.push(order);
    s.carts[account] = [];
    return order;
  });
}
