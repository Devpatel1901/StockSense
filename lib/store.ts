// Tiny JSON-file store. Good enough for a hackathon; swap for Postgres/SQLite when you need to.
// The web app and the CLI share it, so approvals clicked in the browser unblock a CLI run.
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { config } from "./config";

export type User = {
  id: string;
  name: string;
  profileId?: string;
  /** One Notte profile per store, so a cart the store keeps in the browser survives from one run to the next. */
  profiles?: Record<string, string>;
};
export type Site = { id: string; userId: string; name: string; loginUrl: string; connectedAt?: string };
export type Step = { at: string; tool: string; input: unknown; output: unknown; blocked?: boolean };
export type Run = {
  id: string;
  userId: string;
  /** Chore id, or "shop.<phase>" for a restock order phase. Also the key lessons are stored under. */
  choreId: string;
  orderId?: string;
  status: "running" | "waiting_approval" | "succeeded" | "failed";
  sessionId?: string;
  viewerUrl?: string;
  traceId?: string;
  steps: Step[];
  summary?: string;
  error?: string;
  startedAt: string;
  endedAt?: string;
};
export type Approval = {
  id: string;
  runId: string;
  action: string;
  payee: string;
  amountUsd: number;
  reason: string;
  status: "pending" | "approved" | "denied" | "expired";
  decidedBy?: string;
  createdAt: string;
  decidedAt?: string;
  used?: boolean;
};
export type Lesson = {
  choreId: string;
  text: string;
  fromRunId: string;
  at: string;
  /** The trace the lesson was learned from, when traceroot is on: click through to check what taught it. */
  traceId?: string;
  traceUrl?: string;
};

export type CartLine = { name: string; size?: string; qty: number; unitPrice: number; lineTotal: number };
export type Cart = {
  store: string;
  storeId?: string;
  lines: CartLine[];
  subtotal?: number;
  shipping?: number;
  tax?: number;
  /** What the store will charge, shipping and tax included when the page shows them. */
  total: number;
  notes?: string;
};
/** One store's answer to an order: the cart its build run reported, if any. */
export type Quote = {
  storeId: string;
  store: string;
  runId?: string;
  cart?: Cart;
  /** The run passed its final check: every requested item is in the cart. */
  complete: boolean;
  error?: string;
};
/**
 * building → review ⇄ editing → placing → placed. cancelled and failed end an order.
 * Each arrow out of building/editing/placing is one agent run (one Notte session, one trace).
 */
export type OrderStatus = "building" | "review" | "editing" | "placing" | "placed" | "cancelled" | "failed";
export type Order = {
  id: string;
  userId: string;
  /** What the user asked for, word for word. */
  request: string;
  /** Change requests, oldest first. The last one is what the current edit run is applying. */
  edits: string[];
  status: OrderStatus;
  /** The store the order will be placed at, and its cart. */
  storeId?: string;
  cart?: Cart;
  /** Every store's cart from the build, for the comparison. */
  quotes?: Quote[];
  /** Goes up by one every time the agent reports a new cart. An approval is for one version only. */
  cartVersion: number;
  approved?: { version: number; total: number; by: string; at: string };
  runIds: string[];
  /** Set when the agent started this order from the household's buying pattern (lib/shop/restock.ts). */
  restock?: RestockPlan;
  confirmation?: string;
  error?: string;
  createdAt: string;
  updatedAt: string;
};
/** One past order, as a store's order history page shows it, or as this app placed it. Dates are YYYY-MM-DD. */
export type PastOrder = {
  storeId: string;
  store: string;
  number: string;
  date: string;
  items: { name: string; qty: number; unitPrice?: number }[];
  source: "store" | "app";
};
/** The order history read from one store's account page. */
export type History = { storeId: string; store: string; fetchedAt: string; runId?: string; orders: PastOrder[] };
/** What a product is for: "Harbor Paper Towels, 2 Rolls" → paper towels, used up and bought again. */
export type NeedInfo = { need: string; consumable: boolean };
/** One need the agent expects the household to buy, and why. */
export type PredictedNeed = {
  need: string;
  /** Recency-weighted share of recent orders that had it, 0..1. */
  score: number;
  /** "in 3 of your last 4 orders, last Dec 2" */
  reason: string;
  /** The products bought for it last time: the household's usual. */
  products: { name: string; qty: number }[];
  lastBought: string;
};
export type RestockPlan = {
  trigger: "chat" | "auto";
  asOf: string;
  items: PredictedNeed[];
  maybe: PredictedNeed[];
  cadenceDays?: number;
  lastOrder?: string;
  nextOrder?: string;
};
/** How a restock prediction did against what the human finally bought. */
export type RestockFeedback = {
  orderId: string;
  at: string;
  predicted: string[];
  kept: string[];
  removed: string[];
  added: string[];
  /** kept / predicted */
  precision: number;
  /** kept / bought */
  recall: number;
};

/** Every message in or out of Photon / Primitive (or their mocks), so the UI can show the conversation. */
export type Message = { id: string; channel: "photon" | "email" | "console"; direction: "in" | "out"; text: string; from?: string; at: string; mocked?: boolean };
type DB = {
  users: User[];
  sites: Site[];
  runs: Run[];
  approvals: Approval[];
  lessons: Lesson[];
  messages: Message[];
  orders: Order[];
  /** Where to send Photon updates: the last conversation an owner texted from. */
  /** The Photon conversation the owner last texted from: replies and updates go there, sent as agentId. */
  photonSpace?: { spaceId: string; agentId?: string; handle: string; platform: string };
  /** Photon message ids already handled. Delivery is at-least-once, so retries must not start a second run. */
  photonSeen?: string[];
  /** The owner's latest email to the agent. Under Primitive's General sending, email can only go out as a reply to it. */
  emailThread?: { emailId: string; from: string; subject: string; at: string };
  /** Where the owner last talked to the agent. Updates by email only follow an email conversation. */
  lastInbound?: "photon" | "email";
  /** Order history read from each store's account page (lib/shop/history.ts). */
  histories?: History[];
  /** Product name (lower case) → its need. Filled by the model once per product, then reused. */
  needs?: Record<string, NeedInfo>;
  /** Buying-pattern state: needs the human turned down (left out until the date), feedback, the daily check. */
  restock?: { snoozed?: Record<string, string>; feedback?: RestockFeedback[]; lastAutoCheck?: string };
};

const empty = (): DB => ({ users: [], sites: [], runs: [], approvals: [], lessons: [], messages: [], orders: [] });
const file = () => path.resolve(config.dataDir, "db.json");

export function read(): DB {
  try {
    return { ...empty(), ...JSON.parse(fs.readFileSync(file(), "utf8")) };
  } catch {
    return empty();
  }
}

/** Read-modify-write. Atomic rename so a crash never leaves half a file. */
export function update<T>(fn: (db: DB) => T): T {
  const db = read();
  const out = fn(db);
  fs.mkdirSync(path.dirname(file()), { recursive: true });
  const tmp = `${file()}.${process.pid}.${Date.now()}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(db, null, 2));
  fs.renameSync(tmp, file());
  return out;
}

export const id = (prefix: string) => `${prefix}_${crypto.randomBytes(6).toString("hex")}`;
export const now = () => new Date().toISOString();

export function getOrCreateUser(userId = "me"): User {
  return update((db) => {
    let u = db.users.find((x) => x.id === userId);
    if (!u) db.users.push((u = { id: userId, name: userId }));
    return u;
  });
}
