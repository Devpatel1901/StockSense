// Check your setup in 5 seconds: which keys are set, and whether Notte answers.
//   npm run doctor
import { config } from "@/lib/config";

const line = (ok: boolean | "mock", name: string, note = "") =>
  console.log(`${ok === "mock" ? "mock" : ok ? " ok " : "MISS"}  ${name}${note ? `  ${note}` : ""}`);

let notteOk = false;
if (config.notte.apiKey) {
  const r = await fetch("https://api.notte.cc/profiles?page_size=1", { headers: { Authorization: `Bearer ${config.notte.apiKey}` } }).catch(() => undefined);
  notteOk = r?.ok ?? false;
}
line(notteOk, "Notte", notteOk ? "" : "set NOTTE_API_KEY (https://console.notte.cc/apikeys)");

const base = process.env.LLM_BASE_URL;
const llmKey =
  config.llm.provider === "anthropic"
    ? process.env.ANTHROPIC_API_KEY
    : base
      ? process.env.LLM_API_KEY || process.env.OPENAI_API_KEY
      : process.env.OPENAI_API_KEY;
line(Boolean(llmKey), `LLM (${config.llm.provider}${base ? ` via ${new URL(base).host}` : ""}, ${config.llm.model})`, llmKey ? "" : "set OPENAI_API_KEY");
line(config.traceroot.enabled, "traceroot", config.traceroot.enabled ? "" : "optional: TRACEROOT_API_KEY (runs still keep a local step log)");
// Photon (beta): does the key work for this project, and where do its webhooks point?
let photonApiNote = "";
if (!config.photon.mock) {
  const { photonApi } = await import("@/lib/adapters/photon");
  const r = await photonApi("/webhooks/destinations?pageSize=100").catch(() => undefined);
  const hints: Record<number, string> = {
    401: "PHOTON_API_KEY is wrong, expired or revoked",
    403: "the key belongs to another project or lacks project:read",
    404: "PHOTON_PROJECT_ID doesn't match the key",
  };
  if (!r) photonApiNote = "api.photon.codes not reachable";
  else if (!r.ok) photonApiNote = `API says HTTP ${r.status}: ${hints[r.status] ?? "see the response in the dashboard's activity log"}`;
  else {
    const { destinations = [] } = (await r.json()) as { destinations?: Array<{ url?: string; status?: string }> };
    const live = destinations.filter((d) => d.status !== "disabled").map((d) => d.url);
    photonApiNote = live.length ? `webhooks → ${live.join(", ")}` : "no webhook yet: npm run photon:webhook -- https://<tunnel>";
  }
}
const photonGaps = [
  photonApiNote.startsWith("API says") || photonApiNote.includes("not reachable") ? photonApiNote : "",
  !config.photon.webhookSecret
    ? "PHOTON_WEBHOOK_SECRET (npm run photon:webhook saves it)"
    : !config.photon.webhookSecret.startsWith("whsec_") && "PHOTON_WEBHOOK_SECRET doesn't look like a whsec_… secret: run npm run photon:webhook",
  !config.photon.owners.length && "PHOTON_OWNERS (every sender will be ignored)",
].filter(Boolean);
line(
  config.photon.mock ? "mock" : !photonGaps.length,
  "Photon (beta)",
  config.photon.mock
    ? "messages are logged, not sent"
    : photonGaps.length
      ? photonGaps.join("; ")
      : `owners: ${config.photon.owners.join(", ")} · ${photonApiNote}`,
);
line(config.primitive.mock ? "mock" : true, "Primitive", config.primitive.mock ? "emails are logged, not sent" : "");
// Stores: does the page answer from here? (Notte's cloud browser also needs it public: a tunnel for the stand-in.)
for (const s of config.stores) {
  const r = await fetch(s.url, { redirect: "manual", signal: AbortSignal.timeout(8000) }).catch(() => undefined);
  const up = Boolean(r && r.status < 500);
  const local = /localhost|127\.0\.0\.1/.test(s.url);
  const gaps = [!s.username && "a username", !s.password && "a password"].filter(Boolean);
  line(
    up && !gaps.length && !local,
    `Store "${s.name}" (${s.url})`,
    !up
      ? `not reachable${local ? ": start the app" : ""}`
      : local
        ? "Notte's cloud browser can't open localhost: set APP_URL to a tunnel URL"
        : gaps.length
          ? `set ${gaps.join(" and ")}`
          : `payee on the payment page: "${s.payee}"`,
  );
}
console.log(
  `\nspend limits: $${config.trust.maxPerPaymentUsd}/payment, $${config.trust.maxDailyUsd}/day` +
    (config.trust.allowedPayees.length ? `, payees: ${config.trust.allowedPayees.join(", ")}` : ""),
);
process.exit(notteOk && llmKey ? 0 : 1);
