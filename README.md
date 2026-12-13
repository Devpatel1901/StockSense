# Personal Agents Hackathon boilerplate

A personal agent that does a real chore in a real browser, asks you before it spends money, and gets better each run.

- **Notte** runs the browser: one profile per user, a live view you can take over from your phone, and agent sessions that reuse your login.
- **smol machines** isolates the agent in a microVM. Your API keys never enter it.
- **traceroot** traces every LLM call and browser action. The agent reads its own trace after each run and writes lessons for the next one.
- **Photon** lets you message the agent and approve payments over iMessage or WhatsApp.
- **Primitive** gives the agent its own email inbox.
- **OpenAI** by default. Any provider plugs in with one env var.

The example chore pays a $42.50 electricity bill on [ParaBank](https://parabank.parasoft.com), a public demo bank built for test automation. The money is fake. **Never point this at a real account or a real card.**

## Quickstart (10 minutes)

Needs Node 22+ (24 recommended). `npm run test:live` also needs Google Chrome installed locally (or `CHROME_PATH`).

```bash
git clone https://github.com/nottelabs/hackathon-boilerplate && cd hackathon-boilerplate
npm install
cp .env.example .env        # set NOTTE_API_KEY and OPENAI_API_KEY
npm run doctor              # checks keys; shows which sponsors are live vs mocked
npm run dev                 # http://localhost:3000 (works on your phone on the same Wi-Fi)
```

In the app:

1. **Open the site and log in.** A Notte browser opens ParaBank in the embedded live view. Click *Register*, create any demo user (fake data is fine), then tap **I'm logged in, save it**. Your login is saved to your Notte profile.
2. **Run chore.** Watch the agent fill the Bill Pay form live. Before it clicks *Send Payment* it stops and asks you: **Approve** or **Deny**.
3. Run it again. The *What it learned* list feeds the next run.

From the terminal instead:

```bash
npm run connect -- pay-electric-bill   # prints a live-view URL; log in from any device, press Enter
npm run chore -- pay-electric-bill     # approve with y/N in the terminal, or in the web app
npm run eval -- pay-electric-bill 3    # 3 runs in a row: success, steps, time, lessons used
                                       # (each paid run counts toward MAX_DAILY_USD; raise it for long evals)
./smol/run.sh pay-electric-bill        # same chore inside a smol microVM (see smol/README.md)
```

## How it works

```mermaid
flowchart LR
  you([You, on your phone]) -- "web app / Photon / email" --> app
  subgraph app [This app: Next.js + CLI]
    ui[Mobile web UI] --> runner[Agent loop<br/>AI SDK + tools]
    runner --> trust{Trust gate<br/>limits + approval}
    runner --> learn[Lessons from<br/>last trace]
    store[(.data/db.json)]
  end
  subgraph smol [smol machine, optional]
    runner
  end
  runner -- "observe / fill / click / act" --> notte[Notte cloud browser<br/>user's profile]
  ui -- "embedded live view" --> notte
  notte --> site[Target site<br/>ParaBank demo]
  runner -. spans .-> tr[traceroot]
  tr -. trace .-> learn
  trust -- "approve?" --> photon[Photon] & prim[Primitive]
```

One run, step by step:

1. `ensureProfile()` creates **one Notte profile per user** and stores its id (names aren't unique). It saves a session config on the profile: the 430x655 phone viewport and, optionally, a sticky proxy country/city.
2. **Login bootstrap**: a session with `profile: { persist: true }` and a 15-minute idle timeout, shown in an iframe at `viewer_url + &mode=embed-minimal&interactive=1` with `aspect-ratio: 430/655`. Stopping it saves cookies and localStorage to the profile.
3. **Agent run**: a new session on the same profile with `persist: false`, so runs never overwrite your login. The LLM drives it through Notte's page API: `observe`, `scrape`, `execute` (goto, fill, click, select) and `act` (plain-English steps).
4. **Trust gate.** Before a click, the gate reads the button's label. *Pay, send, submit, confirm, cancel, dispute* and similar need an approved, unused approval: one approval allows one click. Targets it can't identify are refused. To get approval the agent calls `request_approval`, which:
   - checks the payee and amount are really on the page (text + form values),
   - applies hard limits (per payment, per day, payee allowlist). Over-limit requests are denied without asking anyone,
   - then waits for you on the web app, Photon, email or the terminal.
5. **Verify.** The run only counts as a success if Notte's `check` agrees the final page confirms it, not just because the model says so.
6. **Learn.** The model reads the run's trace (from traceroot if configured, else the local step log) and writes up to 3 short lessons. The next run gets them in its prompt.
7. The session is always stopped in a `finally`.

## Project layout

```
app/page.tsx            mobile UI: connect, live view, run, approve, lessons, messages
app/api/...             connect, runs, approvals, state, photon + primitive webhooks
lib/notte.ts            profiles, login + agent sessions, embed URL      <- start here
lib/agent/chores.ts     the chores (add yours)
lib/agent/tools.ts      the agent's tools + trust gate
lib/agent/run.ts        one run: session -> LLM loop -> verify -> stop -> learn
lib/agent/learn.ts      read the trace, write lessons
lib/trust/              spend limits, approvals
lib/adapters/           photon.ts, primitive.ts, notify.ts, webhook signatures
lib/tracing.ts          traceroot
lib/llm.ts              pluggable model
scripts/                chore, connect, eval, doctor, e2e-notte (live test)
smol/                   run.sh + README for the microVM
```

## StockSense: restock orders over chat

Text the agent what the household needs. It fills a cart at the store, sends the cart back for review, takes changes, and only buys after a plain "yes".

```
"paper towels and milk"  ──► build run at every store ──► 🔎 totals compared, cheapest cart (v1) sent to you
"use Corner Market"      ──► (no run)                 ──► 🛒 that store's cart (v2)
"make it 2 packs"        ──► edit run                 ──► 🛒 cart (v3) sent to you
"yes"                    ──► place run                ──► ✅ order placed / payment sent
```

- **Every order is priced at every store.** Configure up to three (`STORE_*`, `STORE2_*`, `STORE3_*`). Build runs go in parallel and stop at the checkout review step, so the totals you compare include shipping and tax. The cheapest cart that has everything is picked; "use <store>" or "use B" switches.
- **Each run is its own** Notte session and traceroot trace (`order.build`, `order.edit`, `order.place`), grouped by order id, with the store in its metadata. Nothing waits for you inside a browser session; your reply starts the next phase. Lessons are kept per phase and store (`shop.build:<store>`), since one store's checkout says little about another's. The learner sees the task's instructions and may not write a lesson that contradicts or cuts them short, or that names this order's products; in the prompt, lessons are hints and the task wins. (Without that, a run once learned "stop at the cart page" and the next build gave up.)
- **Each store has its own Notte profile, saved after every run.** Some stores keep the cart and delivery details in the browser (localStorage), so the purchase run must find what the build run left. If the cart was lost anyway, the place run rebuilds it from the approved list; the pinned total still has to match.
- **Approving is never left to the model.** Only a plain "yes" (or "ok", "go ahead"…) to a cart that is waiting places an order. The model only sorts other messages into a new order, a change, cancel, status or help ([`lib/inbound.ts`](lib/inbound.ts)).
- **One approval, one cart.** "yes" pins the cart version and total and is checked against the spend limits. The place run gets a single-use approval for exactly that total, and the click gate refuses "Place order" / "Pay with …" if the page shows a different total or payee (`STORE_PAYEE`). Checkout steps like "Continue to payment" don't use the approval up. Build and edit runs can't request approvals at all.
- **The agent's reports are checked against the page.** `report_cart` rejects a cart whose line totals or total aren't on the page; `report_order` rejects a confirmation message or order number that isn't on the confirmation page ([`lib/shop/tools.ts`](lib/shop/tools.ts)).
- **Single-page stores** that change checkout steps without changing the URL are handled: after each click the tools compare a page fingerprint (URL, heading, number of controls) and tell the agent to observe again when it changed.
- **Only owners can command it**: `PHOTON_OWNERS` for iMessage/WhatsApp, `PRIMITIVE_OWNERS` (default `NOTIFY_EMAIL`) for email. Everyone else is ignored.

**Stand-in store.** Until your own mock store is ready, the app serves one at `/store` ([`app/store`](app/store/%5B%5B...path%5D%5D/route.ts), [`lib/standin/`](lib/standin/)): a server-side cart per test account, a fake checkout, and the traps from the write-up (a cheaper pack that costs more per unit, a look-alike product, an out-of-stock item, a free-shipping threshold, a cookie banner). Notte's browser runs in the cloud, so the store has to be public: run the app behind a tunnel and set `APP_URL` to it. To use your team's store, set `STORE_URL`, `STORE_NAME`, `STORE_PAYEE`, `STORE_USERNAME`, `STORE_PASSWORD`; add `STORE2_URL=standin` to compare it with the stand-in.

Try it from the terminal while Photon is mocked:

```bash
npm run dev                  # terminal 1: app + stand-in store
cloudflared tunnel --url http://localhost:3000   # terminal 2: then set APP_URL to the printed URL and restart terminal 1
npm run chat                 # terminal 3: "2 bags of coffee and paper towels", then changes, "yes"
```

ngrok's free plan shows its own warning page to browsers, and the agent's browser would hit it on every run; cloudflared's quick tunnels don't.

### The usual: carts from the buying pattern

The agent can also work out what you need. It reads the past orders on the store's account page (Harbor Store: "Purchase history" at `/account/orders`) and learns what you buy regularly. Then it builds that cart through the same flow: every store, comparison, your changes, "yes".

```
"the usual" / "what do I need?"  ──► history run (only if the saved copy is >24h old) ──► predict ──► 🧠 what's due and why
                                 ──► build run at every store ──► 🔎 comparison ──► your changes ──► "yes" ──► place run
daily check (RESTOCK_HOUR)       ──► same, when the next order is due (RESTOCK_DUE_WITHIN_DAYS)
```

- **History** ([`lib/shop/history.ts`](lib/shop/history.ts)). A read-only browser run (`restock.history` trace) signs in if asked and opens the history page. It then calls `save_order_history`, which reads the whole page text itself and extracts orders with the model. It keeps only orders whose number, date and product names are really on the page. Orders this app placed are added too, except orders at the stand-in store (test runs).
- **Needs** ([`lib/shop/needs.ts`](lib/shop/needs.ts)). Brands change from order to order, so each product is mapped once by the model to a need ("ClearDay Paper Towels, 6 Triple Rolls" → paper towels), with a flag for one-off purchases (lamps, pans, pillows never come back). The mapping is saved and reused.
- **Pattern** ([`lib/shop/predict.ts`](lib/shop/predict.ts), plain code).
  - **When:** the median gap between orders gives the next order date.
  - **What:** each need's recency-weighted share of recent orders that had anything used up in them (order *k* back weighs 0.7^k). A need goes in the cart at ≥ `RESTOCK_INCLUDE` (0.6) and is offered as "maybe" at ≥ `RESTOCK_MAYBE` (0.4). The cart asks for the product bought last time, or the closest match at another store.
  - **Result on the store's 10 built-in orders:** you shop every ~14 days. Bread, paper towels, onions, tomatoes, eggs and milk go in the cart; potatoes is "maybe"; oranges, tofu and the cookware are left out.
- **Feedback** ([`lib/shop/feedback.ts`](lib/shop/feedback.ts)). When you say "yes", the predicted needs are compared with the cart you approved. Precision, recall, and what you removed or added go to the dashboard and to a `restock.feedback` trace in the order's traceroot session, next to `restock.predict`. A need you removed is left out of the next restock.
- **Backtest.** `npm run restock:eval` hides each of the last 5 orders, predicts it from the ones before, and prints precision/recall by threshold and decay. Add `-- --fixture` to run it on the built-in orders without a browser or model.

```bash
npm run restock                 # read the history if needed, print what's due and why
npm run restock -- --refresh    # read the history in the browser now
npm run restock -- --build      # start the restock order too, as if you texted "the usual"
npm run restock:eval            # backtest the prediction
```

| Piece | File |
| --- | --- |
| Order record and messages | [`lib/shop/orders.ts`](lib/shop/orders.ts) |
| Order history, needs, pattern, feedback | [`lib/shop/history.ts`](lib/shop/history.ts), [`needs.ts`](lib/shop/needs.ts), [`predict.ts`](lib/shop/predict.ts), [`feedback.ts`](lib/shop/feedback.ts) |
| "The usual" and the daily check | [`lib/shop/restock.ts`](lib/shop/restock.ts), [`scheduler.ts`](lib/shop/scheduler.ts), [`instrumentation.ts`](instrumentation.ts) |
| Build / edit / place runs | [`lib/shop/phases.ts`](lib/shop/phases.ts) |
| Router for every channel | [`lib/inbound.ts`](lib/inbound.ts) |
| General run loop | `runTask` in [`lib/agent/run.ts`](lib/agent/run.ts) |

## Add your own chore

Add an entry to [`lib/agent/chores.ts`](lib/agent/chores.ts): `loginUrl`, `startUrl`, the `task` in plain English, the expected `payment` (payee + amount), and a yes/no `successCheck`. `cancel-membership` and `dispute-charge` are there as templates: point them at a test site you control.

For the bench's own sandbox sites (pay-rent, cancel subscriptions, dispute charges), see [personal-agent-bench](https://github.com/traceroot-ai/personal-agent-bench). Its world only runs in Docker. To reach it from a Notte cloud browser, expose it with the hosted-world proxy in [traceroot-harbor's bayline-pay-rent example](https://github.com/traceroot-ai/traceroot-harbor/tree/main/examples/bayline-pay-rent) and a tunnel. That path is documented upstream; it isn't wired in here.

## Environment

See [`.env.example`](.env.example). Required: `NOTTE_API_KEY`, `OPENAI_API_KEY`.

| Variable | What it does |
| --- | --- |
| `NOTTE_API_KEY` | [console.notte.cc/apikeys](https://console.notte.cc/apikeys) |
| `OPENAI_API_KEY`, `LLM_PROVIDER`, `LLM_MODEL`, `LLM_BASE_URL`, `LLM_API_KEY` | Model. Default `openai` / `gpt-5.4-mini`. `LLM_BASE_URL` = any OpenAI-compatible gateway |
| `MAX_PER_PAYMENT_USD`, `MAX_DAILY_USD`, `ALLOWED_PAYEES`, `APPROVAL_TIMEOUT_SEC` | Hard limits, checked before a human is asked |
| `APP_TOKEN` | Shared secret for the web app. Set it before you expose the app |
| `NOTTE_VIEWPORT_*`, `NOTTE_PROXY_COUNTRY`, `NOTTE_PROXY_CITY` | Session viewport, sticky exit location |
| `TRACEROOT_API_KEY`, `TRACEROOT_HOST_URL`, `TRACEROOT_GIT_REPO`, `TRACEROOT_GIT_REF` | Tracing |
| `PHOTON_PROJECT_ID`, `PHOTON_API_KEY`, `PHOTON_WEBHOOK_SECRET`, `PHOTON_OWNERS`, `PHOTON_MOCK` | Messaging (Photon beta). Empty = mock |
| `PRIMITIVE_API_KEY`, `PRIMITIVE_WEBHOOK_SECRET`, `PRIMITIVE_FROM`, `NOTIFY_EMAIL`, `PRIMITIVE_OWNERS`, `PRIMITIVE_TRUSTED` | Email. Empty = mock |
| `STORE_URL`, `STORE_NAME`, `STORE_PAYEE`, `STORE_USERNAME`, `STORE_PASSWORD` (and `STORE2_*`, `STORE3_*`) | The stores every order is compared across. A URL of `standin` is the stand-in store. Default: only the stand-in at `$APP_URL/store` |
| `STANDIN_NAME`, `STANDIN_USERNAME`, `STANDIN_PASSWORD`, `STORE_TEST_TOKEN` | The stand-in store's name, test account and scoring token |
| `DELIVERY_*` | Fake delivery details for checkout forms |
| `APP_URL` | Public URL used in messages, and the stand-in store's address |

## Sponsors

### Notte · [docs.notte.cc](https://docs.notte.cc)

Everything is in [`lib/notte.ts`](lib/notte.ts) and [`lib/agent/tools.ts`](lib/agent/tools.ts), using [`notte-sdk`](https://www.npmjs.com/package/notte-sdk).

- [Browser profiles](https://docs.notte.cc/features/sessions/browser-profiles): one per user, `persist: true` to log in, `persist: false` to run.
- [Embed in your app](https://docs.notte.cc/features/sessions/embed-iframe): `mode=embed-minimal&interactive=1`, iframe aspect ratio = session viewport.
- Profile session config (`PUT /profiles/{id}/session-config`): viewport + sticky proxy location for every session.
- Page API: `observe`, `scrape`, `execute`, `act` (with `dry_run` so the gate sees the target first), `check`.
- The agent runs **our** loop over the page API, not `POST /agents/start` (deprecated).

### smol machines · [smolmachines.com/docs](https://smolmachines.com/docs)

[`smol/run.sh`](smol/run.sh) runs a chore in a microVM with an egress allowlist and `--credential` key injection, so keys never enter the VM. Details in [`smol/README.md`](smol/README.md). MCP: `npx -y smolmachines-mcp`.

### traceroot · [traceroot.ai/docs](https://traceroot.ai/docs)

[`lib/tracing.ts`](lib/tracing.ts): `TraceRoot.initialize()` plus AI SDK OpenTelemetry, so each run is one trace. The root `chore.<id>` span holds the model calls (`invoke_agent`, `chat`, `execute_tool`) and a `tool.<name>` span for each Notte call. The Notte session id and profile id are set as trace metadata. [`lib/agent/learn.ts`](lib/agent/learn.ts) fetches the trace back (`GET /api/v1/public/traces/{id}?fields=full`) and turns it into lessons. CLI: `npx -y traceroot-cli@latest traces get <trace_id>`. See also [traceroot + Notte](https://traceroot.ai/docs/integrations/notte) and [personal-agent-bench](https://github.com/traceroot-ai/personal-agent-bench).

### Photon (beta) · [photon.codes](https://photon.codes/docs/beta) · [dashboard](https://app.beta.photon.codes)

[`app/api/photon/webhook`](app/api/photon/webhook/route.ts) receives Photon's `message.received` event ([webhook docs](https://photon.codes/docs/beta/message-delivery/webhook)): it checks the Standard Webhooks signature (`webhook-id`, `webhook-timestamp`, `webhook-signature`), ignores anyone not in `PHOTON_OWNERS`, drops retried deliveries by `webhook-id`, answers at once and does the work afterwards (Photon waits 20 s, then retries). [`lib/adapters/photon.ts`](lib/adapters/photon.ts) replies with `POST https://api.photon.codes/v1/projects/{id}/messages` into the conversation the owner last texted from.

Setup:

1. In the dashboard, add the number or Apple Account email you text from under **iMessage** (shared line). Photon assigns your agent a number. On a shared line **you text first**: the agent can only reply after your first message.
2. Under **API keys**, copy the project id (`pho_prj_…`) and create a key (`pho_sk_…`, `project:read` + `project:write`). Put them in `.env` as `PHOTON_PROJECT_ID` and `PHOTON_API_KEY`, your handle in `PHOTON_OWNERS`, and remove `PHOTON_MOCK`.
3. Start the app and a tunnel (`cloudflared tunnel --url http://localhost:3000`), then `npm run photon:webhook -- https://<tunnel>`. It creates the webhook destination, deletes the ones it made before, and saves the `whsec_…` signing secret to `.env`. Run it again whenever the tunnel URL changes.
4. `npm run doctor`, then text "status" to the agent's number.

### Primitive · [primitive.dev](https://primitive.dev)

[`lib/adapters/primitive.ts`](lib/adapters/primitive.ts) emails you updates from the agent's own address. [`app/api/primitive/webhook`](app/api/primitive/webhook/route.ts) stores all inbound mail (signature checked); the agent reads it with `check_inbox`, for receipts and one-time codes. Mail from an owner (`PRIMITIVE_OWNERS`, default `NOTIFY_EMAIL`) is also a command, with quoted reply text stripped: a new order, a change, "yes", "cancel", "status", or `yes <id>` for a chore's payment. The answer goes back by email, as a real reply in your thread (`POST /v1/emails/{id}/reply`). New Primitive organizations are in **General sending**, which only allows one-to-one replies to mail you received: so order updates go by email only while your last message to the agent was an email (as replies in that thread), and orders started on iMessage get updates there only. Once Primitive support moves you to Trusted sending, set `PRIMITIVE_TRUSTED=1` to let the agent start new emails. A From header can be forged, so keep spend limits tight.

### OpenAI

[`lib/llm.ts`](lib/llm.ts) uses the Vercel AI SDK. Defaults to OpenAI; `LLM_PROVIDER=anthropic` or `LLM_BASE_URL=<gateway>` switches provider without code changes.

## How this maps to the judging criteria

| Criterion | Where |
| --- | --- |
| **Real chore end to end (30%)** | Pays a bill on a live demo bank: login once from your phone, then the agent fills the form, gets approval, pays, and the final page is checked. `npm run test:live` proves it against production. |
| **Improvement and evals (25%)** | After each run the agent reads its trace and writes lessons for the next one. `npm run eval -- <chore> N` prints success, steps, time and lessons used per run. Plug in [personal-agent-bench](https://github.com/traceroot-ai/personal-agent-bench) for a graded score. |
| **Trust and spending limits (20%)** | Per-payment, daily and payee limits; the page cross-check; one approval per commit click; unknown targets refused; approvals from phone, email or terminal; keys kept out of the VM by smol. |
| **Stack (15%)** | Notte browser + profile, `./smol/run.sh` microVM, traceroot spans around every run. |
| **Taste and fun (10%)** | Mobile-first UI, live view you can take over, text your agent. Make it yours. |

## What's verified

Verified live on Dec 13, 2026, against production APIs:

- **Notte, end to end** (`npm run test:live`, passes on the committed code): create a profile → login session (persist, 15 min idle, 430x655) → embed URL loaded on a phone-sized screen → typed into the remote browser by touch → login saved to the profile → agent run on the profile pays the $42.50 bill after approval → both sessions closed → profile deleted and gone.
- **Web app on a phone-sized screen** (headless Chrome, DPR 3): connect, live view, run, approval card, approve and deny both work.
- **Evals**: `npm run eval` on a fresh store: 4/4 succeeded, 12–16 s each, lessons grew 0 → 8. An earlier batch showed the daily cap denying the 5th payment of the day.
- **smol machine**: `./smol/run.sh pay-electric-bill` paid the bill from inside a microVM. The guest only saw a placeholder for `NOTTE_API_KEY`; the approval came from the host.
- **traceroot wiring**: spans export over OTLP with the expected names (`chore.*`, `tool.*`, `invoke_agent`, `chat`, `execute_tool`), checked against a local collector. **Not run against app.traceroot.ai** (no key).
- **LLM**: runs used `openai/gpt-5.4-mini` through OpenRouter (`LLM_BASE_URL`). The direct OpenAI path is the AI SDK default, but we didn't run it live because our key had no credits.

Written from docs, **not run live**: **Photon** and **Primitive**, which are mocked without keys. Their webhook signature checks are unit tested; Photon's against the Standard Webhooks test vector.

## Known limitations

- **IndexedDB isn't saved in profiles.** We checked on Dec 13, 2026: a profile restored cookies and localStorage, but an IndexedDB record written in the same session came back empty. Notte's [profile docs](https://docs.notte.cc/features/sessions/browser-profiles) say the same. Apps that keep auth in IndexedDB (redux-persist/localforage, some Firebase setups) will look logged out on the next run. Workarounds:
  - pick targets that keep their session in cookies, like ParaBank, or
  - log in at the start of each run with stored credentials (a [Notte vault](https://docs.notte.cc)), or
  - over CDP (`cdp_url`), read the IndexedDB stores before stopping the login session, then write them back on the next session's first page load.
- **Live view on phones.** Inside an `<iframe>` on a high-DPR screen, the Notte viewer paints the stream at 1/devicePixelRatio of the frame. The `Viewer` component in [`app/page.tsx`](app/page.tsx) works around it by rendering the iframe DPR-times larger and zooming it back down, which fixes the picture and mouse input. In our headless-Chrome tests, touch input inside the iframe on DPR > 1 still didn't reach the browser, so the connect screen has an **Open full screen** link that loads the viewer directly; touch works there. Not tested on a physical iPhone.
- `observe` can miss bare `<input>`s that have no label or id (ParaBank's Bill Pay form). The agent also scans form fields in the DOM and targets them by CSS selector.
- The store is a JSON file, and the app has no user accounts (`APP_TOKEN` is a shared secret). Fine for a demo; swap both before anything real.

## Tests

```bash
npm test            # unit: spend limits, approvals (single use, expiry, daily cap), page cross-check, webhook signatures, embed URL
npm run test:live   # live e2e against Notte production (needs NOTTE_API_KEY + an LLM key; ~3 min; cleans up)
npm run typecheck
```
