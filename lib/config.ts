// All configuration lives here. Every value comes from the environment (see .env.example).
const num = (v: string | undefined, d: number) => (v && !Number.isNaN(Number(v)) ? Number(v) : d);
const bool = (v: string | undefined) => v === "1" || v === "true";
const appUrl = process.env.APP_URL ?? "http://localhost:3000";
const list = (v: string | undefined) => (v ?? "").split(",").map((s) => s.trim()).filter(Boolean);
const slug = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "") || "store";

/** A store the restock agent shops at. Everything the agent may type here is a test value: it shows up in prompts and traces. */
export type StoreConfig = {
  /** Stable key: names the store's Notte profile and its lessons. */
  id: string;
  /** What the user sees in chat. */
  name: string;
  /** The payee name the store's payment page shows. The pay click is only allowed if it is on the page. */
  payee: string;
  url: string;
  /** Test account for the store. The agent also uses it if the payment step asks it to sign in (e.g. ParaBank). */
  username: string;
  password: string;
  /** Scoring only, never given to the agent: GET <testApi>/state, POST <testApi>/reset, with x-test-token. */
  testApi?: string;
  testToken?: string;
  /** The signed-in page that lists past orders. The buying pattern is learned from it (lib/shop/history.ts). */
  historyUrl?: string;
};

// The stand-in store this app serves at /store (lib/standin). Notte's cloud browser reaches it only
// through a public tunnel: set APP_URL to the tunnel URL.
const standin = {
  name: process.env.STANDIN_NAME || "Corner Market",
  url: `${appUrl.replace(/\/$/, "")}/store`,
  username: process.env.STANDIN_USERNAME || "test@restock.dev",
  password: process.env.STANDIN_PASSWORD || "test-only-password",
  testToken: process.env.STORE_TEST_TOKEN ?? "",
};
const standinStore = (): StoreConfig => ({
  id: slug(standin.name),
  name: standin.name,
  payee: standin.name,
  url: standin.url,
  username: standin.username,
  password: standin.password,
  testApi: `${standin.url}/api/test`,
  testToken: standin.testToken,
});

/**
 * STORE_*, STORE2_*, STORE3_*: up to three stores, compared for every order. A slot whose URL is "standin"
 * is the stand-in store. Without STORE_URL the only store is the stand-in. Unset credentials fall back to STORE_'s.
 */
function storeFromEnv(prefix: string): StoreConfig | undefined {
  const env = (k: string) => process.env[`${prefix}_${k}`] || undefined;
  const url = env("URL")?.replace(/\/$/, "");
  if (!url) return undefined;
  if (url === "standin") return standinStore();
  const name = env("NAME") ?? new URL(url).hostname;
  return {
    id: env("ID") ?? slug(name),
    name,
    payee: env("PAYEE") ?? name,
    url,
    username: env("USERNAME") ?? env("EMAIL") ?? process.env.STORE_USERNAME ?? "",
    password: env("PASSWORD") ?? process.env.STORE_PASSWORD ?? "",
    testApi: env("TEST_API")?.replace(/\/$/, ""),
    testToken: env("TEST_TOKEN"),
    historyUrl: env("HISTORY_URL") ?? `${url}/account/orders`,
  };
}
const configuredStores = ["STORE", "STORE2", "STORE3"].map(storeFromEnv).filter((s): s is StoreConfig => Boolean(s));
const stores = configuredStores.length ? configuredStores : [standinStore()];

export const config = {
  notte: {
    apiKey: process.env.NOTTE_API_KEY ?? "",
    // Mobile viewport so the live view fits a phone. Keep the iframe aspect ratio in sync (see lib/notte.ts).
    viewport: { width: num(process.env.NOTTE_VIEWPORT_WIDTH, 430), height: num(process.env.NOTTE_VIEWPORT_HEIGHT, 655) },
    // Optional sticky exit location, saved on the profile (PUT /profiles/{id}/session-config).
    proxyCountry: process.env.NOTTE_PROXY_COUNTRY || undefined,
    proxyCity: process.env.NOTTE_PROXY_CITY || undefined,
  },
  llm: {
    provider: process.env.LLM_PROVIDER ?? "openai",
    model: process.env.LLM_MODEL ?? "gpt-5.4-mini",
  },
  trust: {
    maxPerPaymentUsd: num(process.env.MAX_PER_PAYMENT_USD, 100),
    maxDailyUsd: num(process.env.MAX_DAILY_USD, 200),
    // Comma-separated payee allowlist. Empty = any payee (still needs approval).
    allowedPayees: list(process.env.ALLOWED_PAYEES),
    approvalTimeoutSec: num(process.env.APPROVAL_TIMEOUT_SEC, 300),
  },
  photon: {
    // Photon beta platform (app.beta.photon.codes). Project id: pho_prj_…, from the API keys page.
    projectId: process.env.PHOTON_PROJECT_ID ?? "",
    // Project API key (pho_sk_…) with project:read and project:write. PHOTON_PROJECT_SECRET is accepted too.
    apiKey: process.env.PHOTON_API_KEY || process.env.PHOTON_PROJECT_SECRET || "",
    // The whsec_… signing secret Photon returns once, when the webhook destination is created (npm run photon:webhook).
    webhookSecret: process.env.PHOTON_WEBHOOK_SECRET ?? "",
    apiUrl: (process.env.PHOTON_API_URL || "https://api.photon.codes").replace(/\/$/, ""),
    apiVersion: process.env.PHOTON_API_VERSION || "2026-07-01",
    // The agent's own user (pho_usr_…). Optional: read from each inbound message, or looked up.
    agentId: process.env.PHOTON_AGENT_ID || undefined,
    // Who may talk to the agent: phone numbers (E.164, +15551234567) or Apple Account emails. Everyone else is ignored.
    owners: list(process.env.PHOTON_OWNERS),
    mock: bool(process.env.PHOTON_MOCK) || !process.env.PHOTON_PROJECT_ID || !(process.env.PHOTON_API_KEY || process.env.PHOTON_PROJECT_SECRET),
  },
  primitive: {
    apiKey: process.env.PRIMITIVE_API_KEY ?? "",
    webhookSecret: process.env.PRIMITIVE_WEBHOOK_SECRET ?? "",
    from: process.env.PRIMITIVE_FROM ?? "",
    notifyTo: process.env.NOTIFY_EMAIL ?? "",
    // Addresses allowed to command the agent and approve by email. Default: NOTIFY_EMAIL only.
    owners: list(process.env.PRIMITIVE_OWNERS || process.env.NOTIFY_EMAIL),
    mock: bool(process.env.PRIMITIVE_MOCK) || !process.env.PRIMITIVE_API_KEY,
    // Set once Primitive support moves the organization to Trusted sending: then the agent may start new emails.
    // Default (General sending): it only replies to emails it received.
    trusted: bool(process.env.PRIMITIVE_TRUSTED),
  },
  // Stores the restock agent compares for every order, in the order given. See storeFromEnv above.
  stores,
  standin,
  // Test delivery details for checkout forms. Fake on purpose: never put a real address here.
  delivery: {
    name: process.env.DELIVERY_NAME || "Alex Tester",
    email: process.env.DELIVERY_EMAIL || "alex.tester@example.com",
    phone: process.env.DELIVERY_PHONE || "555-0100",
    street: process.env.DELIVERY_STREET || "1 Test Lane",
    city: process.env.DELIVERY_CITY || "Bloomington",
    state: process.env.DELIVERY_STATE || "IN",
    zip: process.env.DELIVERY_ZIP || "47401",
  },
  // Learn the household's buying pattern from a store's past orders and build the usual cart (lib/shop/restock.ts).
  restock: {
    // The store whose order history is read: RESTOCK_STORE (a store id), else the first store with a history page.
    storeId: process.env.RESTOCK_STORE || stores.find((s) => s.historyUrl)?.id,
    // Once a day at RESTOCK_HOUR (server local time), start a restock order if the next one is due. RESTOCK_AUTO=0 turns it off.
    auto: process.env.RESTOCK_AUTO !== "0",
    hour: num(process.env.RESTOCK_HOUR, 9),
    // "Due" = the usual next order date is at most this many days away.
    dueWithinDays: num(process.env.RESTOCK_DUE_WITHIN_DAYS, 2),
    // Recency-weighted share of recent orders a need must reach to go in the cart, or to be offered as "maybe".
    include: num(process.env.RESTOCK_INCLUDE, 0.6),
    maybe: num(process.env.RESTOCK_MAYBE, 0.4),
    // Read the order history again when the saved copy is older than this.
    historyMaxAgeHours: num(process.env.RESTOCK_HISTORY_MAX_AGE_HOURS, 24),
  },
  // Text the owner a watch-only Notte live-view link when each order run starts. LIVE_VIEW_LINKS=0 turns it off.
  liveViewLinks: process.env.LIVE_VIEW_LINKS !== "0",
  traceroot: { enabled: Boolean(process.env.TRACEROOT_API_KEY) && process.env.TRACEROOT_ENABLED !== "false" },
  appUrl,
  dataDir: process.env.DATA_DIR ?? ".data",
};
