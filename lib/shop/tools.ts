// Tools only restock runs have. The agent reports what it sees; we check the report against the page,
// so the cart the human approves is the cart the store has, not the model's idea of it.
import { tool, type ToolSet } from "ai";
import { z } from "zod";
import { step, pageText, type ToolCtx } from "../agent/tools";
import type { Cart } from "../store";
import type { StoreConfig } from "../config";

const round = (n: number) => Math.round(n * 100) / 100;
/**
 * Is this amount on the page? Plain "6.96", or a price drawn with the cents as a superscript,
 * which reads as "$696" or "$ 6 96" in the page text (the team store's cart page does this).
 */
export const onPage = (text: string, amount: number) => {
  const t = text.replace(/,/g, "");
  if ([amount.toFixed(2), String(amount)].some((a) => t.includes(a))) return true;
  const [dollars, cents] = amount.toFixed(2).split(".");
  return new RegExp(`\\$\\s*${dollars}\\s*${cents}(?!\\d)`).test(t);
};

const lineSchema = z.object({
  name: z.string().describe("Product name as the cart shows it"),
  size: z.string().optional().describe("Size or pack, e.g. '12 oz' or '6 double rolls'"),
  qty: z.number().int().positive(),
  unitPrice: z.number().nonnegative().describe("Price of one item"),
  lineTotal: z.number().nonnegative().describe("qty × unitPrice, as the cart shows it"),
});
const cartSchema = z.object({
  lines: z.array(lineSchema),
  subtotal: z.number().nonnegative().optional(),
  shipping: z.number().nonnegative().optional().describe("0 if free"),
  tax: z.number().nonnegative().optional(),
  total: z.number().nonnegative().describe("The order total the page shows: with shipping and tax if it lists them"),
  notes: z.string().optional().describe("Anything the human should know, e.g. an item that was out of stock and left out"),
});
type CartReport = z.infer<typeof cartSchema>;

/** Problems with a reported cart, checked against the page text. Empty = the report matches the page. */
export function checkCartReport(report: CartReport, page: string): string[] {
  const problems: string[] = [];
  for (const l of report.lines) {
    if (Math.abs(round(l.qty * l.unitPrice) - l.lineTotal) > 0.011)
      problems.push(`${l.name}: ${l.qty} × ${l.unitPrice} is not ${l.lineTotal}.`);
    if (!onPage(page, l.lineTotal)) problems.push(`${l.name}: line total ${l.lineTotal.toFixed(2)} is not on the page.`);
  }
  if (!onPage(page, report.total)) problems.push(`Total ${report.total.toFixed(2)} is not on the page.`);
  return problems;
}

export function shopTools(ctx: ToolCtx, store: StoreConfig): ToolSet {
  return {
    report_cart: tool({
      description:
        "Report the order exactly as the page you are on shows it: the checkout review step if the store has one (it includes shipping and tax), else the cart page. Call it before finish.",
      inputSchema: cartSchema,
      execute: step(ctx, "report_cart", async (report: CartReport) => {
        const problems = checkCartReport(report, await pageText(ctx.sessionId));
        if (problems.length) return { accepted: false, problems, hint: "Observe the page with the items and total, and report exactly what it shows." };
        const cart: Cart = { store: store.name, storeId: store.id, ...report };
        ctx.cart = cart;
        return { accepted: true };
      }),
    }),

    report_order: tool({
      description: "Report the confirmation page after the order is placed or the payment is sent.",
      inputSchema: z.object({
        headline: z.string().min(1).describe('The confirmation message exactly as the page shows it, e.g. "Order confirmed" or "Payment sent"'),
        reference: z
          .string()
          .optional()
          .describe("The order number or payment confirmation number exactly as the page shows it. Leave out if there is none. Never an account number."),
      }),
      execute: step(ctx, "report_order", async ({ headline, reference }: { headline: string; reference?: string }) => {
        const page = (await pageText(ctx.sessionId)).toLowerCase();
        const missing = [headline, reference].filter((t): t is string => Boolean(t) && !page.includes(t!.toLowerCase()));
        if (missing.length) return { accepted: false, problem: `Not on the page: ${missing.map((m) => `"${m}"`).join(", ")}.` };
        ctx.confirmation = reference;
        ctx.confirmationText = headline;
        return { accepted: true };
      }),
    }),
  };
}
