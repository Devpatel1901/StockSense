// The stand-in store, driven through its route handler like a browser would.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";

beforeEach(() => {
  vi.resetModules();
  process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "hb-store-"));
  process.env.STORE_NAME = "Corner Market";
  process.env.STANDIN_USERNAME = "test@restock.dev";
  process.env.STANDIN_PASSWORD = "pw";
  process.env.STORE_TEST_TOKEN = "tok";
});

/** A tiny browser: keeps cookies, follows nothing, talks to the route handler directly. */
async function browser() {
  const route = await import("@/app/store/[[...path]]/route");
  const jar = new Map<string, string>();
  const send = async (method: "GET" | "POST", url: string, form?: Record<string, string>, headers: Record<string, string> = {}) => {
    const u = new URL(url, "http://localhost");
    const parts = u.pathname.replace(/^\/store\/?/, "").split("/").filter(Boolean);
    const req = new Request(u, {
      method,
      headers: { cookie: [...jar].map(([k, v]) => `${k}=${v}`).join("; "), ...headers },
      body: form ? new URLSearchParams(form) : undefined,
    });
    const res = await route[method](req, { params: Promise.resolve({ path: parts }) });
    for (const c of res.headers.getSetCookie()) {
      const [kv] = c.split(";");
      const [k, v] = kv.split("=");
      if (/Max-Age=0/.test(c)) jar.delete(k);
      else jar.set(k, v);
    }
    return { status: res.status, location: res.headers.get("location"), text: await res.text() };
  };
  return { get: (u: string, h?: Record<string, string>) => send("GET", u, undefined, h), post: (u: string, f: Record<string, string> = {}, h?: Record<string, string>) => send("POST", u, f, h) };
}

describe("stand-in store", () => {
  it("covers the first page with a cookie banner until it's dismissed", async () => {
    const b = await browser();
    expect((await b.get("/store")).text).toMatch(/We value your privacy/);
    const r = await b.post("/store/consent", { back: "/store?q=coffee", choice: "accept" });
    expect(r).toMatchObject({ status: 303, location: "/store?q=coffee" });
    expect((await b.get("/store")).text).not.toMatch(/We value your privacy/);
  });

  it("searches, and shows the traps: out-of-stock item, look-alike product, two pack sizes", async () => {
    const b = await browser();
    const coffee = (await b.get("/store?q=ground+coffee")).text;
    expect(coffee).toMatch(/Ground Coffee[\s\S]*12 oz[\s\S]*32 oz/);
    const milk = (await b.get("/store?q=oat+milk")).text;
    expect(milk).toMatch(/Out of stock/);
    expect(milk).toMatch(/aria-label="Add Oatfield Oat Milk Barista Edition 32 fl oz to cart"/);
  });

  it("asks you to sign in before you can use a cart, and rejects other credentials", async () => {
    const b = await browser();
    expect((await b.post("/store/cart/add", { sku: "SS-PT-6", qty: "1" })).location).toMatch(/^\/store\/login/);
    expect((await b.get("/store/cart")).location).toMatch(/^\/store\/login\?next=%2Fstore%2Fcart/);
    expect((await b.post("/store/login", { email: "test@restock.dev", password: "wrong", next: "/store" })).status).toBe(401);
    expect((await b.post("/store/login", { email: "test@restock.dev", password: "pw", next: "https://evil.example/" })).location).toBe("/store");
  });

  it("keeps the cart on the account, so a fresh browser that signs in sees it", async () => {
    const a = await browser();
    await a.post("/store/login", { email: "test@restock.dev", password: "pw", next: "/store" });
    await a.post("/store/cart/add", { sku: "SS-PT-2", qty: "3" });
    const b = await browser();
    await b.post("/store/login", { email: "test@restock.dev", password: "pw", next: "/store/cart" });
    expect((await b.get("/store/cart")).text).toMatch(/SoftSheet Paper Towels[\s\S]*2 double rolls[\s\S]*\$14\.97/);
  });

  it("adds, updates, removes, charges shipping under $35 and places an order", async () => {
    const b = await browser();
    await b.post("/store/login", { email: "test@restock.dev", password: "pw", next: "/store" });
    expect((await b.post("/store/cart/add", { sku: "MR-GRD-12", qty: "2" })).location).toBe("/store/cart?added=MR-GRD-12");
    await b.post("/store/cart/add", { sku: "BS-DS-19", qty: "1" });
    await b.post("/store/cart/add", { sku: "OF-OM-64", qty: "1" }); // out of stock: ignored
    let cart = (await b.get("/store/cart")).text;
    expect(cart).toMatch(/\$17\.98/); // 2 × 8.99
    expect(cart).toMatch(/Shipping<\/span><span>\$5\.99/);
    expect(cart).toMatch(/\$27\.46/); // 17.98 + 3.49 + 5.99
    expect(cart).not.toMatch(/Oatfield Oat Milk Original/);

    await b.post("/store/cart/update", { sku: "MR-GRD-12", qty: "4" }); // 35.96 + 3.49 → free shipping
    await b.post("/store/cart/remove", { sku: "BS-DS-19" });
    cart = (await b.get("/store/cart")).text;
    expect(cart).toMatch(/Shipping<\/span><span>Free/);
    expect(cart).toMatch(/Total<\/strong><strong class="price">\$35\.96/);
    expect(cart).toMatch(/Proceed to checkout/);

    const checkout = (await b.get("/store/checkout")).text;
    expect(checkout).toMatch(/Corner Market[\s\S]*\$35\.96[\s\S]*Place order/); // store name + total for the gate's page check
    const placed = await b.post("/store/checkout/place");
    expect(placed.location).toMatch(/^\/store\/orders\/CM-\d{5}$/);
    const confirmation = (await b.get(placed.location!)).text;
    expect(confirmation).toMatch(/Order number: <strong>CM-\d{5}/);
    expect((await b.get("/store/cart")).text).toMatch(/Your cart is empty/);
  });

  it("exposes state and reset to the scorer only, with the test token", async () => {
    const b = await browser();
    await b.post("/store/login", { email: "test@restock.dev", password: "pw", next: "/store" });
    await b.post("/store/cart/add", { sku: "PF-WF-3", qty: "1" });
    expect((await b.get("/store/api/test/state")).status).toBe(404);
    const state = JSON.parse((await b.get("/store/api/test/state", { "x-test-token": "tok" })).text);
    expect(state.carts["test@restock.dev"]).toEqual([{ sku: "PF-WF-3", qty: 1 }]);
    expect((await b.post("/store/api/test/reset", {}, { "x-test-token": "tok" })).status).toBe(200);
    expect(JSON.parse((await b.get("/store/api/test/state", { "x-test-token": "tok" })).text)).toEqual({ carts: {}, orders: [] });
  });
});
