// Stand-in store HTML. Plain server-rendered forms (JavaScript only closes the cookie banner):
// what a browser agent sees is what the server has.
import { config } from "../config";
import { CATALOG, SHIPPING, search, totals, type Product } from "./catalog";
import type { StoreOrder } from "./state";

const BASE = "/store";
const esc = (s: string) => s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);
const money = (n: number) => `$${n.toFixed(2)}`;
const perUnit = (p: Product) => `${money(p.price / p.amount)} / ${p.unit}`;

const CSS = `
*{box-sizing:border-box}body{margin:0;font:15px/1.45 system-ui,-apple-system,Segoe UI,Roboto,sans-serif;color:#1d1d1f;background:#f6f6f3}
header{display:flex;gap:12px;align-items:center;justify-content:space-between;padding:12px 16px;background:#1f5f3f;color:#fff}
header a{color:#fff;text-decoration:none}header .brand{font-weight:700;font-size:18px}
main{max-width:760px;margin:0 auto;padding:16px}
form.search{display:flex;gap:8px;margin:0 0 16px}input,select{font:inherit;padding:8px;border:1px solid #bbb;border-radius:8px;background:#fff}
input[type=search],input[type=email],input[type=password]{flex:1;min-width:0;width:100%}
button,.button{font:inherit;padding:8px 14px;border:0;border-radius:8px;background:#1f5f3f;color:#fff;cursor:pointer;text-decoration:none;display:inline-block}
button.secondary{background:#e4e4de;color:#1d1d1f}button:disabled{background:#c9c9c4;cursor:not-allowed}
.card{background:#fff;border:1px solid #e2e2dc;border-radius:12px;padding:12px 14px;margin:0 0 10px}
.row{display:flex;gap:10px;align-items:center;justify-content:space-between;flex-wrap:wrap}
.muted{color:#6b6b66;font-size:13px}.price{font-weight:700}.oos{color:#a33;font-weight:600}
table{width:100%;border-collapse:collapse}td,th{padding:8px 4px;border-bottom:1px solid #eee;text-align:left}td.num,th.num{text-align:right}
.notice{background:#fff7d6;border:1px solid #ecd98a;padding:10px 12px;border-radius:10px;margin:0 0 12px}
.consent{position:fixed;inset:0;background:rgba(0,0,0,.55);display:flex;align-items:flex-end;justify-content:center;z-index:10}
.consent .box{background:#fff;max-width:520px;width:100%;margin:16px;padding:16px;border-radius:14px}
`;

/**
 * Cookie banner trap: covers the page until dismissed. Like a real store's, it closes in place, so
 * anything already typed into the page survives. Without JavaScript the form posts back instead.
 */
function consent(back: string) {
  return `<div class="consent" id="consent" role="dialog" aria-modal="true" aria-label="Cookie preferences"><div class="box">
<h2 style="margin-top:0">We value your privacy</h2>
<p>We use cookies to run the store and to understand how it is used.</p>
<form method="post" action="${BASE}/consent" class="row" style="justify-content:flex-end" onsubmit="return consentChoice(event)">
<input type="hidden" name="back" value="${esc(back)}">
<button class="secondary" name="choice" value="reject">Reject non-essential</button>
<button name="choice" value="accept">Accept all cookies</button>
</form></div></div>
<script>
function consentChoice(e) {
  var choice = (e.submitter && e.submitter.value) || "reject";
  document.cookie = "cm_consent=" + choice + "; path=${BASE}; max-age=2592000; samesite=lax";
  document.getElementById("consent").remove();
  return false;
}
</script>`;
}

export type PageCtx = { account?: string; consented: boolean; path: string; cartCount: number; notice?: string };

function layout(title: string, body: string, ctx: PageCtx) {
  return `<!DOCTYPE html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${esc(title)} · ${esc(config.standin.name)}</title><style>${CSS}</style></head><body>
<header><a class="brand" href="${BASE}">${esc(config.standin.name)}</a>
<nav class="row" style="gap:14px">${ctx.account ? `<span class="muted" style="color:#d9eadf">${esc(ctx.account)}</span>` : `<a href="${BASE}/login">Sign in</a>`}
<a href="${BASE}/cart">Cart (${ctx.cartCount})</a></nav></header>
<main>${ctx.notice ? `<div class="notice" role="status">${esc(ctx.notice)}</div>` : ""}${body}</main>
${ctx.consented ? "" : consent(ctx.path)}
</body></html>`;
}

function productCard(p: Product) {
  const label = `${p.name} ${p.size}`;
  return `<div class="card"><div class="row"><div>
<div><strong>${esc(p.name)}</strong></div>
<div class="muted">${esc(p.size)} · ${esc(perUnit(p))}</div></div>
<div class="price">${money(p.price)}</div></div>
${
  p.inStock
    ? `<form method="post" action="${BASE}/cart/add" class="row" style="justify-content:flex-end;margin-top:8px">
<input type="hidden" name="sku" value="${p.sku}">
<label>Qty <select name="qty" aria-label="Quantity of ${esc(label)}">${[1, 2, 3, 4, 5, 6].map((n) => `<option>${n}</option>`).join("")}</select></label>
<button aria-label="Add ${esc(label)} to cart">Add to cart</button></form>`
    : `<div class="row" style="justify-content:flex-end;margin-top:8px"><span class="oos">Out of stock</span>
<button disabled aria-label="${esc(label)} is out of stock">Add to cart</button></div>`
}</div>`;
}

export function homePage(q: string, ctx: PageCtx) {
  const results = q ? search(q) : CATALOG;
  return layout(
    q ? `Search: ${q}` : "Shop",
    `<form class="search" method="get" action="${BASE}" role="search">
<input type="search" name="q" value="${esc(q)}" placeholder="Search products" aria-label="Search products">
<button>Search</button></form>
<p class="muted">Free shipping on orders of ${money(SHIPPING.freeFrom)} or more. Otherwise ${money(SHIPPING.fee)}.</p>
${q ? `<h1 style="font-size:18px">${results.length} result${results.length === 1 ? "" : "s"} for “${esc(q)}”</h1>` : `<h1 style="font-size:18px">All products</h1>`}
${results.map(productCard).join("") || `<p>No products match. <a href="${BASE}">See all products</a>.</p>`}`,
    ctx,
  );
}

function cartTable(lines: { sku: string; qty: number }[], editable: boolean) {
  const t = totals(lines);
  const rows = t.items
    .map((l) => {
      const label = `${l.product.name} ${l.product.size}`;
      const controls = editable
        ? `<div class="row" style="gap:6px;justify-content:flex-end">
<form method="post" action="${BASE}/cart/update" class="row" style="gap:6px">
<input type="hidden" name="sku" value="${l.sku}">
<select name="qty" aria-label="Quantity of ${esc(label)}">${[0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10].map((n) => `<option${n === l.qty ? " selected" : ""}>${n}</option>`).join("")}</select>
<button class="secondary" aria-label="Update quantity of ${esc(label)}">Update</button></form>
<form method="post" action="${BASE}/cart/remove"><input type="hidden" name="sku" value="${l.sku}">
<button class="secondary" aria-label="Remove ${esc(label)}">Remove</button></form></div>`
        : `× ${l.qty}`;
      return `<tr><td><strong>${esc(l.product.name)}</strong><div class="muted">${esc(l.product.size)} · ${money(l.product.price)} each</div></td>
<td class="num">${controls}</td><td class="num price">${money(l.lineTotal)}</td></tr>`;
    })
    .join("");
  return {
    t,
    html: `<table><thead><tr><th>Item</th><th class="num">Qty</th><th class="num">Price</th></tr></thead><tbody>${rows}</tbody></table>
<div class="card" style="margin-top:12px"><div class="row"><span>Subtotal</span><span>${money(t.subtotal)}</span></div>
<div class="row"><span>Shipping</span><span>${t.shipping === 0 ? "Free" : money(t.shipping)}</span></div>
<div class="row"><strong>Total</strong><strong class="price">${money(t.total)}</strong></div></div>`,
  };
}

export function cartPage(lines: { sku: string; qty: number }[], ctx: PageCtx) {
  if (!lines.length)
    return layout("Cart", `<h1 style="font-size:20px">Your cart</h1><p>Your cart is empty.</p><a class="button" href="${BASE}">Continue shopping</a>`, ctx);
  const { html } = cartTable(lines, true);
  return layout(
    "Cart",
    `<h1 style="font-size:20px">Your cart</h1>${html}
<div class="row" style="margin-top:12px"><a href="${BASE}">Continue shopping</a><a class="button" href="${BASE}/checkout">Proceed to checkout</a></div>`,
    ctx,
  );
}

export function checkoutPage(lines: { sku: string; qty: number }[], ctx: PageCtx) {
  if (!lines.length) return layout("Checkout", `<p>Your cart is empty.</p><a href="${BASE}">Continue shopping</a>`, ctx);
  const { html } = cartTable(lines, false);
  return layout(
    "Checkout",
    `<h1 style="font-size:20px">Checkout · ${esc(config.standin.name)}</h1>
<div class="card"><strong>Ship to</strong><div>Test Household, 1 Test Street, Springfield, 00000</div></div>
<div class="card"><strong>Payment</strong><div>Test card •••• 4242 (demo store: no real payment is taken)</div></div>
${html}
<form method="post" action="${BASE}/checkout/place" style="margin-top:12px;text-align:right"><button>Place order</button></form>`,
    ctx,
  );
}

export function loginPage(next: string, error: string | undefined, ctx: PageCtx) {
  return layout(
    "Sign in",
    `<h1 style="font-size:20px">Sign in to ${esc(config.standin.name)}</h1>
${error ? `<div class="notice" role="alert">${esc(error)}</div>` : ""}
<form method="post" action="${BASE}/login" class="card" style="display:grid;gap:10px;max-width:380px">
<input type="hidden" name="next" value="${esc(next)}">
<label>Email<input type="email" name="email" autocomplete="username" required></label>
<label>Password<input type="password" name="password" autocomplete="current-password" required></label>
<button>Sign in</button></form>
<p class="muted">Demo store: test accounts only.</p>`,
    ctx,
  );
}

export function confirmationPage(order: StoreOrder, ctx: PageCtx) {
  return layout(
    "Order confirmed",
    `<h1 style="font-size:20px">Thank you! Your order is confirmed.</h1>
<div class="card"><div>Order number: <strong>${esc(order.id)}</strong></div><div>Total charged: <strong>${money(order.total)}</strong> (demo: no real payment)</div></div>
<table><tbody>${order.lines.map((l) => `<tr><td>${esc(l.name)} <span class="muted">${esc(l.size)}</span></td><td class="num">× ${l.qty}</td><td class="num">${money(l.lineTotal)}</td></tr>`).join("")}</tbody></table>
<p><a href="${BASE}">Continue shopping</a></p>`,
    ctx,
  );
}

export function notFoundPage(ctx: PageCtx) {
  return layout("Not found", `<p>Page not found. <a href="${BASE}">Go to the store</a>.</p>`, ctx);
}
