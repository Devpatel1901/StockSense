// Runs the daily restock check inside the Next.js server (started from instrumentation.ts).
// Every 15 minutes it asks dailyCheck, which acts once a day from RESTOCK_HOUR on. RESTOCK_AUTO=0 turns it off.
import { config } from "../config";
import { dailyCheck } from "./restock";

const EVERY_MS = 15 * 60_000;

export function startRestockScheduler(): void {
  // Next.js may load this module more than once in dev: start one timer per process.
  const g = globalThis as { __restockScheduler?: boolean };
  if (!config.restock.auto || g.__restockScheduler) return;
  g.__restockScheduler = true;
  const tick = () => dailyCheck().catch((e) => console.error("[restock] daily check failed:", e instanceof Error ? e.message : e));
  setTimeout(tick, 30_000).unref();
  setInterval(tick, EVERY_MS).unref();
  console.log(`[restock] daily check on: from ${config.restock.hour}:00, when the next order is due within ${config.restock.dueWithinDays} days`);
}
