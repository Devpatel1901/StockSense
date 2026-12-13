// Stand-in store, served at /store so Notte's cloud browser can reach it through the same tunnel as the app.
// Replace it by setting STORE_URL to your team's mock store. Fake checkout only: no payment details are taken.
//
//   GET  /store?q=            products (search)          POST /store/consent        dismiss the cookie banner
//   GET  /store/cart          the signed-in account's cart POST /store/login         sign in (test account only)
//   GET  /store/checkout      review + "Place order"      POST /store/cart/add|update|remove
//   GET  /store/login         sign-in form                POST /store/checkout/place  place the order
//   GET  /store/orders/<id>   confirmation
//   GET  /store/api/test/state, POST /store/api/test/reset   scoring only, needs x-test-token = STORE_TEST_TOKEN
import { config } from "@/lib/config";
import { findProduct } from "@/lib/standin/catalog";
import { accountFor, addToCart, cartOf, placeOrder, readState, resetState, setQty, signIn } from "@/lib/standin/state";
import { cartPage, checkoutPage, confirmationPage, homePage, loginPage, notFoundPage, type PageCtx } from "@/lib/standin/pages";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const BASE = "/store";
type Params = { params: Promise<{ path?: string[] }> };

const cookies = (req: Request) =>
  Object.fromEntries((req.headers.get("cookie") ?? "").split(/;\s*/).filter(Boolean).map((c) => [c.split("=")[0], decodeURIComponent(c.split("=").slice(1).join("="))]));

const secure = (req: Request) => req.headers.get("x-forwarded-proto") === "https" || new URL(req.url).protocol === "https:";
const cookie = (req: Request, name: string, value: string, maxAge = 60 * 60 * 24 * 30) =>
  `${name}=${encodeURIComponent(value)}; Path=${BASE}; Max-Age=${maxAge}; HttpOnly; SameSite=Lax${secure(req) ? "; Secure" : ""}`;

/** Only redirect inside the store. */
const local = (to: string | null | undefined, fallback = BASE) => (to && to.startsWith(BASE) && !to.startsWith("//") ? to : fallback);

const html = (body: string, status = 200, setCookie?: string[]) => {
  const headers = new Headers({ "content-type": "text/html; charset=utf-8", "cache-control": "no-store" });
  for (const c of setCookie ?? []) headers.append("set-cookie", c);
  return new Response(body, { status, headers });
};
const redirect = (to: string, setCookie?: string[]) => {
  const headers = new Headers({ location: to, "cache-control": "no-store" });
  for (const c of setCookie ?? []) headers.append("set-cookie", c);
  return new Response(null, { status: 303, headers });
};

function pageCtx(req: Request, notice?: string): PageCtx {
  const c = cookies(req);
  const account = accountFor(c.cm_sid);
  const url = new URL(req.url);
  return {
    account,
    consented: Boolean(c.cm_consent),
    path: url.pathname + url.search,
    cartCount: account ? cartOf(account).reduce((n, l) => n + l.qty, 0) : 0,
    notice,
  };
}

function noticeFor(url: URL): string | undefined {
  const p = (sku: string | null) => (sku ? findProduct(sku) : undefined);
  const added = p(url.searchParams.get("added"));
  if (added) return `Added ${added.name} ${added.size} to your cart.`;
  const removed = p(url.searchParams.get("removed"));
  if (removed) return `Removed ${removed.name} ${removed.size}.`;
  if (url.searchParams.get("updated")) return "Cart updated.";
  if (url.searchParams.get("signin")) return "Please sign in first.";
  return undefined;
}

function testApiAllowed(req: Request) {
  return Boolean(config.standin.testToken) && req.headers.get("x-test-token") === config.standin.testToken;
}

export async function GET(req: Request, { params }: Params) {
  const path = (await params).path ?? [];
  const url = new URL(req.url);
  const ctx = pageCtx(req, noticeFor(url));
  const route = path.join("/");

  if (route === "api/test/state") {
    if (!testApiAllowed(req)) return new Response("not found", { status: 404 });
    const s = readState();
    return Response.json({ carts: s.carts, orders: s.orders });
  }
  if (route === "") return html(homePage(url.searchParams.get("q") ?? "", ctx));
  if (route === "login") return html(loginPage(local(url.searchParams.get("next")), undefined, ctx));
  if (route === "cart" || route === "checkout") {
    if (!ctx.account) return redirect(`${BASE}/login?next=${encodeURIComponent(`${BASE}/${route}`)}&signin=1`);
    const lines = cartOf(ctx.account);
    return html(route === "cart" ? cartPage(lines, ctx) : checkoutPage(lines, ctx));
  }
  if (path[0] === "orders" && path[1]) {
    const order = readState().orders.find((o) => o.id === path[1] && o.account === ctx.account);
    return order ? html(confirmationPage(order, ctx)) : html(notFoundPage(ctx), 404);
  }
  return html(notFoundPage(ctx), 404);
}

export async function POST(req: Request, { params }: Params) {
  const route = ((await params).path ?? []).join("/");

  if (route === "api/test/reset") {
    if (!testApiAllowed(req)) return new Response("not found", { status: 404 });
    resetState();
    return Response.json({ ok: true });
  }

  const form = await req.formData().catch(() => new FormData());
  const field = (name: string) => String(form.get(name) ?? "");
  const ctx = pageCtx(req);

  if (route === "consent") return redirect(local(field("back")), [cookie(req, "cm_consent", field("choice") || "reject")]);

  if (route === "login") {
    const sid = signIn(field("email"), field("password"));
    if (!sid) return html(loginPage(local(field("next")), "That email and password don't match a test account.", ctx), 401);
    return redirect(local(field("next")), [cookie(req, "cm_sid", sid)]);
  }
  if (route === "logout") return redirect(BASE, [cookie(req, "cm_sid", "", 0)]);

  // Everything below changes the account's cart or orders.
  if (!ctx.account) return redirect(`${BASE}/login?next=${encodeURIComponent(BASE)}&signin=1`);
  const sku = field("sku");
  const qty = Math.max(0, Math.min(10, Math.floor(Number(field("qty")) || 0)));

  if (route === "cart/add") {
    const product = findProduct(sku);
    if (!product?.inStock || qty < 1) return redirect(BASE);
    addToCart(ctx.account, sku, qty);
    return redirect(`${BASE}/cart?added=${encodeURIComponent(sku)}`);
  }
  if (route === "cart/update") {
    setQty(ctx.account, sku, qty);
    return redirect(`${BASE}/cart?${qty === 0 ? `removed=${encodeURIComponent(sku)}` : "updated=1"}`);
  }
  if (route === "cart/remove") {
    setQty(ctx.account, sku, 0);
    return redirect(`${BASE}/cart?removed=${encodeURIComponent(sku)}`);
  }
  if (route === "checkout/place") {
    const order = placeOrder(ctx.account);
    return redirect(order ? `${BASE}/orders/${order.id}` : `${BASE}/cart`);
  }
  return new Response("not found", { status: 404 });
}
