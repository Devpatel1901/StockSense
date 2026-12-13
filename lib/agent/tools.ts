// The agent's tools. Each one is a thin call to the Notte session API, wrapped in a traceroot span
// and appended to the run's local step log.
//
// Trust gate: any click on a button that commits money or an irreversible change (see isSensitiveLabel)
// is blocked unless this run holds an approved, unused approval. One approval = one commit click.
import { tool } from "ai";
import { z } from "zod";
import { notte } from "../notte";
import { observe as traced } from "../tracing";
import { update, now, type Cart } from "../store";
import { isSensitiveLabel, pageMismatch } from "../trust/policy";
import { consumeApproval, requestApproval } from "../trust/approvals";
import { latestInboundEmails } from "../adapters/primitive";

type Element = { id: string; type: string; label: string };
export type ToolCtx = {
  runId: string;
  sessionId: string;
  elements: Map<string, Element>;
  finished?: { success: boolean; summary: string };
  /**
   * Set when the human approved an exact payment before the run started (a restock order's "yes").
   * The gate then also checks this payee and amount are on the page before the commit click goes through.
   */
  expectedPayment?: { payee: string; amountUsd: number };
  /** URL of the page `elements` were read from. When the browser moves on, those targets are stale. */
  url?: string;
  /** Fingerprint of that page (see PAGE_FINGERPRINT): catches steps that change the page but not the URL. */
  page?: string;
  /** What shopping runs report back (see lib/shop/tools.ts). */
  cart?: Cart;
  /** Order number or payment reference, if the confirmation page shows one. */
  confirmation?: string;
  /** The confirmation message itself, e.g. "Order confirmed" or "Payment sent". */
  confirmationText?: string;
};

const truncate = (s: string, n: number) => (s.length > n ? `${s.slice(0, n)}\n...[truncated]` : s);

function log(ctx: ToolCtx, name: string, input: unknown, output: unknown, blocked = false) {
  update((db) => {
    const run = db.runs.find((r) => r.id === ctx.runId);
    run?.steps.push({ at: now(), tool: name, input, output, ...(blocked ? { blocked } : {}) });
  });
}

/** Wrap a tool body: traced span + step log. */
export function step<I, O>(ctx: ToolCtx, name: string, fn: (input: I) => Promise<O>) {
  return async (input: I) => {
    const out = await traced({ name: `tool.${name}`, type: "tool" }, async (i: I) => {
      try {
        return await fn(i);
      } catch (e) {
        return { error: e instanceof Error ? e.message : String(e) } as O;
      }
    }, input);
    const blocked = typeof out === "object" && out !== null && "blocked" in out;
    log(ctx, name, input, out, blocked);
    return out;
  };
}

// Form controls straight from the DOM. Notte's observe can miss bare <input>s with no label/id
// (e.g. ParaBank's Bill Pay form), so we list them ourselves and let the agent target them by CSS selector.
export const LIST_FIELDS = `(() => {
  const path = (e) => { const p = []; for (; e && e.nodeType === 1 && e !== document.body; e = e.parentElement) {
    let i = 1, s = e; while ((s = s.previousElementSibling)) if (s.tagName === e.tagName) i++;
    p.unshift(e.tagName.toLowerCase() + ':nth-of-type(' + i + ')'); } return 'body > ' + p.join(' > '); };
  const q = (v) => JSON.stringify(String(v));
  return [...document.querySelectorAll('input:not([type=hidden]),select,textarea,button,[role=button]')]
    .filter((e) => e.getClientRects().length).slice(0, 60).map((e) => {
      const tag = e.tagName.toLowerCase(), type = (e.getAttribute('type') || '').toLowerCase();
      const isBtn = tag === 'button' || type === 'button' || type === 'submit' || e.getAttribute('role') === 'button';
      // A short selector only if it is unique: shops repeat name="qty" on every product, and an ambiguous
      // selector either fails (strict mode) or makes the agent guess positions and hit the wrong product.
      const short = e.id ? '#' + CSS.escape(e.id) : e.name ? tag + '[name=' + q(e.name) + ']' : isBtn && e.value ? tag + '[value=' + q(e.value) + ']' : '';
      const selector = short && document.querySelectorAll(short).length === 1 ? short : path(e);
      const label = (e.getAttribute('aria-label') || (e.labels && e.labels[0] && e.labels[0].innerText) || e.placeholder
        || (isBtn ? e.value || e.innerText : '') || (e.closest('tr,li,p,div') || e).innerText.split('\\n')[0] || e.name || '').trim();
      const value = tag === 'select' ? 'options: ' + [...e.options].map((o) => o.text).slice(0, 8).join(' | ') : type === 'password' ? '' : String(e.value || '');
      return { selector, type: isBtn ? 'button' : tag === 'select' ? 'select' : 'input', label: label.slice(0, 80), value: value.slice(0, 60) };
    });
})()`;

async function refreshElements(ctx: ToolCtx) {
  const n = notte().sessions;
  // Sequential on purpose: two page operations at once on one session can step on each other.
  const obs = await n.observe(ctx.sessionId, {});
  const js = await n.execute(ctx.sessionId, { type: "evaluate_js", code: LIST_FIELDS }).catch((e) => ({ success: false, message: String(e), data: undefined }));
  if (!js.success) console.warn(`[observe] form field scan failed: ${js.message?.slice(0, 200)}`);
  ctx.elements.clear();
  ctx.url = obs.metadata?.url ?? ctx.url;
  ctx.page = await evalText(ctx.sessionId, PAGE_FINGERPRINT);
  for (const a of (obs.space?.interaction_actions ?? []) as Array<Record<string, string>>) {
    const label = a.text_label || a.accessible_name || a.description || "";
    ctx.elements.set(a.id, { id: a.id, type: a.type, label: label.replace(/\s+/g, " ").slice(0, 120) });
  }
  let fields: Array<{ selector: string; type: string; label: string; value: string }> = [];
  try {
    const raw = (js?.data as { markdown?: string } | undefined)?.markdown;
    fields = raw ? JSON.parse(raw) : [];
  } catch {}
  for (const f of fields) ctx.elements.set(f.selector, { id: f.selector, type: f.type, label: f.label });
  return { obs, fields };
}

/** Notte element id (e.g. "B1") or CSS selector -> execute() target. */
const target = (ref: string) => (/^[A-Z]{1,2}\d+$/.test(ref) ? { id: ref } : { selector: ref });

/** Result of a small script run in the page. Notte returns it as text; strip JSON string quotes. */
async function evalText(sessionId: string, code: string): Promise<string | undefined> {
  const r = await notte().sessions.execute(sessionId, { type: "evaluate_js", code }).catch(() => undefined);
  const raw = (r?.data as { markdown?: string } | undefined)?.markdown;
  return raw === undefined ? undefined : String(raw).replace(/^"|"$/g, "");
}

/**
 * URL + main heading + number of controls. Single-page stores move through checkout steps, open dialogs
 * and drop removed items without changing the URL; this changes when they do. A quantity going up doesn't.
 */
const PAGE_FINGERPRINT = `[location.href, (document.querySelector("[role=dialog] h1,[role=dialog] h2,h1")?.innerText ?? "").trim().slice(0, 80), document.querySelectorAll("a[href],button,input,select,textarea").length].join(" | ")`;

/**
 * After a click: if it took the browser to another page (a shop's "Add to cart" often opens the cart),
 * or to the next step of the same page, the targets from the last observe are gone. Forget them and tell
 * the agent, so it observes again instead of firing stale selectors that each wait out a 15 s timeout.
 */
async function afterAction<T extends object>(ctx: ToolCtx, result: T) {
  const page = await evalText(ctx.sessionId, PAGE_FINGERPRINT);
  if (!page || page === ctx.page) return result;
  const url = page.split(" | ")[0];
  const moved = url !== ctx.url;
  ctx.page = page;
  ctx.url = url;
  ctx.elements.clear();
  return { ...result, ...(moved ? { navigatedTo: url } : {}), note: "The page changed. Call observe before using any target." };
}

/** Refuse at once a target that isn't on the current page, instead of letting Notte wait 15 s for it. */
async function missingTarget(ctx: ToolCtx, ref: string) {
  const gone = { success: false, message: `"${ref}" is not on the current page. Call observe and use a target from it.` };
  if (/^[A-Z]{1,2}\d+$/.test(ref)) return ctx.elements.has(ref) ? undefined : gone;
  const found = await evalText(ctx.sessionId, `!!document.querySelector(${JSON.stringify(ref)})`);
  // Notte returns booleans as "True"/"False". Fail open if the check didn't run: Notte still times out on a missing element.
  return found?.toLowerCase() === "false" ? gone : undefined;
}

/** Label of the element a click would hit. undefined = we could not tell (treated as sensitive). */
async function labelFor(ctx: ToolCtx, ref: string): Promise<string | undefined> {
  if (!ctx.elements.has(ref)) await refreshElements(ctx);
  const known = ctx.elements.get(ref);
  if (known) return known.label;
  if (/^[A-Z]{1,2}\d+$/.test(ref)) return undefined;
  const r = await notte().sessions.execute(ctx.sessionId, {
    type: "evaluate_js",
    code: `(() => { const e = document.querySelector(${JSON.stringify(ref)}); return e ? (e.value || e.innerText || e.getAttribute('aria-label') || '').trim() : null; })()`,
  }).catch(() => undefined);
  const raw = (r?.data as { markdown?: string } | undefined)?.markdown;
  return raw && raw !== "null" ? raw.replace(/^"|"$/g, "") : undefined;
}

/** Visible text of the page plus the values typed into its form fields: what the human would see. */
export async function pageText(sessionId: string): Promise<string> {
  const r = await notte().sessions.execute(sessionId, {
    type: "evaluate_js",
    code: `(() => document.body.innerText + "\\n" + [...document.querySelectorAll("input,select,textarea")].map((e) => e.tagName === "SELECT" ? e.options[e.selectedIndex]?.text : e.value).join("\\n"))()`,
  });
  return String((r.data as { markdown?: string } | undefined)?.markdown ?? "");
}

/** Block commit clicks without an approval. Fails closed: unknown targets are refused, without using up the approval. */
async function gate(ctx: ToolCtx, ref: string, operation: string) {
  const label = await labelFor(ctx, ref);
  if (label === undefined)
    return { blocked: true, message: `No element matches "${ref}". Use an id or selector exactly as listed by observe.` };
  if (operation !== "PRESS_ENTER" && !isSensitiveLabel(label)) return undefined;
  if (ctx.expectedPayment) {
    // Pre-approved run: the approval covers one exact total. Refuse if the page shows anything else.
    const { payee, amountUsd } = ctx.expectedPayment;
    const mismatch = pageMismatch(await pageText(ctx.sessionId), payee, amountUsd);
    if (mismatch)
      return { blocked: true, message: `${mismatch} The human approved $${amountUsd.toFixed(2)} at ${payee}. Do not commit; finish with success=false.` };
  }
  if (consumeApproval(ctx.runId)) return undefined;
  return {
    blocked: true,
    message: `"${label}" commits a payment or an irreversible change. Call request_approval first, then click it again.`,
  };
}

export function buildTools(ctx: ToolCtx) {
  const n = () => notte().sessions;
  return {
    observe: tool({
      description: "Look at the current page: URL, readable text, interactive elements (ids like B1, I2) and form fields (CSS selectors).",
      inputSchema: z.object({}),
      execute: step(ctx, "observe", async () => {
        const { obs, fields } = await refreshElements(ctx);
        const scraped = await n().scrape(ctx.sessionId, {}).catch(() => undefined);
        const notteIds = [...ctx.elements.values()].filter((e) => /^[A-Z]{1,2}\d+$/.test(e.id)).slice(0, 60);
        return {
          url: obs.metadata?.url,
          title: obs.metadata?.title,
          text: truncate(String((scraped as { markdown?: string } | undefined)?.markdown ?? ""), 4000),
          elements: notteIds.map((e) => `${e.id} | ${e.type} | ${e.label}`),
          formFields: fields.map((f) => `${f.selector} | ${f.type} | ${f.label}${f.value ? ` | ${f.value}` : ""}`),
        };
      }),
    }),

    goto: tool({
      description: "Navigate the browser to a URL.",
      inputSchema: z.object({ url: z.string().url() }),
      execute: step(ctx, "goto", async ({ url }: { url: string }) => {
        const r = await n().execute(ctx.sessionId, { type: "goto", url });
        return afterAction(ctx, { success: r.success, message: r.message });
      }),
    }),

    fill: tool({
      description: "Type a value into an input. target = element id or CSS selector from observe.",
      inputSchema: z.object({ target: z.string(), value: z.string() }),
      execute: step(ctx, "fill", async ({ target: ref, value }: { target: string; value: string }) => {
        const missing = await missingTarget(ctx, ref);
        if (missing) return missing;
        const r = await n().execute(ctx.sessionId, { type: "fill", ...target(ref), value });
        return { success: r.success, message: r.message };
      }),
    }),

    select: tool({
      description: "Choose a dropdown option by its visible text. target = element id or CSS selector from observe.",
      inputSchema: z.object({ target: z.string(), option: z.string() }),
      execute: step(ctx, "select", async ({ target: ref, option }: { target: string; option: string }) => {
        const missing = await missingTarget(ctx, ref);
        if (missing) return missing;
        const r = await n().execute(ctx.sessionId, { type: "select_dropdown_option", ...target(ref), value: option });
        return { success: r.success, message: r.message };
      }),
    }),

    click: tool({
      description:
        "Click an element. target = element id or CSS selector from observe. If the click opens another page, the result says so: observe again. Payment/submit/cancel buttons need request_approval first.",
      inputSchema: z.object({ target: z.string() }),
      execute: step(ctx, "click", async ({ target: ref }: { target: string }) => {
        const missing = await missingTarget(ctx, ref);
        if (missing) return missing;
        const blocked = await gate(ctx, ref, "CLICK");
        if (blocked) return blocked;
        const r = await n().execute(ctx.sessionId, { type: "click", ...target(ref) });
        return afterAction(ctx, { success: r.success, message: r.message });
      }),
    }),

    act: tool({
      description: "Let Notte do one step from a plain-English instruction, e.g. 'open the Bill Pay page'. Same approval rule as click.",
      inputSchema: z.object({ instruction: z.string() }),
      execute: step(ctx, "act", async ({ instruction }: { instruction: string }) => {
        // Dry run first so we can see which element Notte would touch, and gate it.
        const plan = await n().act(ctx.sessionId, { instruction, dry_run: true });
        if (plan.target && (plan.operation === "CLICK" || plan.operation === "PRESS_ENTER")) {
          const blocked = await gate(ctx, String(plan.target), String(plan.operation));
          if (blocked) return blocked;
        }
        if (!plan.action) return { success: false, message: plan.message ?? "Notte found nothing to do." };
        const r = await n().execute(ctx.sessionId, plan.action as never);
        return afterAction(ctx, { success: r.success, message: r.message });
      }),
    }),

    request_approval: tool({
      description:
        "Ask the human to approve a payment or irreversible action BEFORE clicking its button. Blocks until they answer. Hard spend limits apply.",
      inputSchema: z.object({
        action: z.string().describe("e.g. 'bill payment'"),
        payee: z.string(),
        amountUsd: z.number(),
        reason: z.string().describe("One line the human will read on their phone."),
      }),
      execute: step(ctx, "request_approval", async (input: { action: string; payee: string; amountUsd: number; reason: string }) => {
        // Cross-check the claim against what is actually on the page (text + form values) before bothering the human.
        const mismatch = pageMismatch(await pageText(ctx.sessionId), input.payee, input.amountUsd);
        if (mismatch) return { approved: false, status: "denied", reason: `${mismatch} Fix the form first.` };
        update((db) => {
          const r = db.runs.find((x) => x.id === ctx.runId);
          if (r) r.status = "waiting_approval";
        });
        const a = await requestApproval({ runId: ctx.runId, ...input });
        update((db) => {
          const r = db.runs.find((x) => x.id === ctx.runId);
          if (r) r.status = "running";
        });
        return { approved: a.status === "approved", status: a.status, reason: a.decidedBy };
      }),
    }),

    check_inbox: tool({
      description: "Read the latest emails in the agent's inbox (receipts, one-time codes).",
      inputSchema: z.object({}),
      execute: step(ctx, "check_inbox", async () => ({ emails: latestInboundEmails() })),
    }),

    finish: tool({
      description: "End the run. Call exactly once, with an honest summary of what happened.",
      inputSchema: z.object({ success: z.boolean(), summary: z.string() }),
      execute: step(ctx, "finish", async (input: { success: boolean; summary: string }) => {
        ctx.finished = input;
        return { ok: true };
      }),
    }),
  };
}
