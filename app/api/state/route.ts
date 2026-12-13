import { read } from "@/lib/store";
import { chores } from "@/lib/agent/chores";
import { config } from "@/lib/config";
import { restockSummary } from "@/lib/shop/restock";

export const runtime = "nodejs";

export async function GET() {
  const db = read();
  return Response.json({
    chores: chores.filter((c) => !c.template).map(({ id, title, loginUrl }) => ({ id, title, loginUrl })),
    sites: db.sites,
    runs: db.runs.slice(-5).reverse().map(({ steps, ...r }) => ({ ...r, stepCount: steps.length })),
    lessons: db.lessons.slice(-8).reverse(),
    messages: db.messages.slice(-6).reverse(),
    orders: db.orders.slice(-5).reverse(),
    limits: { maxPerPaymentUsd: config.trust.maxPerPaymentUsd, maxDailyUsd: config.trust.maxDailyUsd },
    restock: restockSummary(),
  });
}
