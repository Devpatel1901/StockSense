// Point Photon at this app: create the webhook destination for a public URL and save its signing secret to .env.
//   npm run photon:webhook -- https://<random>.trycloudflare.com
// Run it again whenever the tunnel URL changes. It deletes this script's older destinations first,
// so Photon stops retrying dead tunnels. The secret is written to .env and never printed.
import fs from "node:fs";
import { config } from "@/lib/config";
import { photonApi } from "@/lib/adapters/photon";

const NAME = "StockSense (npm run photon:webhook)";
const base = process.argv[2]?.replace(/\/$/, "");
if (!base || !/^https:\/\//.test(base)) {
  console.error("Usage: npm run photon:webhook -- https://<your-tunnel-host>   (Photon only calls public https URLs)");
  process.exit(1);
}
if (!config.photon.projectId || !config.photon.apiKey) {
  console.error("Set PHOTON_PROJECT_ID (pho_prj_…) and PHOTON_API_KEY (pho_sk_…) in .env first.");
  process.exit(1);
}
const url = `${base}/api/photon/webhook`;

async function call(path: string, init?: Parameters<typeof photonApi>[1]) {
  const res = await photonApi(path, init);
  const text = await res.text();
  if (!res.ok) {
    const hint =
      res.status === 401 ? " (PHOTON_API_KEY is wrong, expired or revoked)"
      : res.status === 403 ? " (the key belongs to another project, or lacks a permission)"
      : res.status === 404 ? " (PHOTON_PROJECT_ID doesn't match the key)"
      : "";
    throw new Error(`${init?.method ?? "GET"} ${path}: HTTP ${res.status}${hint} ${text.slice(0, 300)}`);
  }
  return text ? JSON.parse(text) : {};
}

type Destination = { destinationId?: string; id?: string; name?: string; url?: string };
const { destinations = [] } = (await call("/webhooks/destinations?pageSize=100")) as { destinations?: Destination[] };
for (const d of destinations.filter((d) => d.name === NAME)) {
  const did = d.destinationId ?? d.id;
  if (!did) continue;
  await call(`/webhooks/destinations/${did}`, { method: "DELETE" });
  console.log(`deleted the old destination for ${d.url}`);
}

const created = (await call("/webhooks/destinations", {
  method: "POST",
  body: { name: NAME, url, enabledEvents: ["message.received"], apiVersion: config.photon.apiVersion },
})) as { destination?: Destination; signingSecret?: string | null };
if (!created.signingSecret) throw new Error("Photon didn't return a signing secret. Delete the destination in the dashboard and run this again.");

// Replace PHOTON_WEBHOOK_SECRET in .env, or add it.
const envFile = ".env";
const env = fs.existsSync(envFile) ? fs.readFileSync(envFile, "utf8") : "";
const line = `PHOTON_WEBHOOK_SECRET=${created.signingSecret}`;
fs.writeFileSync(envFile, /^PHOTON_WEBHOOK_SECRET=.*$/m.test(env) ? env.replace(/^PHOTON_WEBHOOK_SECRET=.*$/m, line) : `${env.replace(/\n?$/, "\n")}${line}\n`);

console.log(`Photon now sends message.received events to ${url}`);
console.log("Saved the new signing secret to .env as PHOTON_WEBHOOK_SECRET.");
console.log("Restart `npm run dev` if it doesn't print \"Reload env: .env\", then text the agent's line from an owner's phone.");

// Which number to text: the project's shared-line assignments, if any.
try {
  const { assignments = [] } = (await call("/platforms/imessage/assignments")) as {
    assignments?: Array<{ handle?: string; assignedPhoneNumber?: string; status?: string }>;
  };
  for (const a of assignments) console.log(`iMessage line ${a.assignedPhoneNumber ?? "?"} is assigned to ${a.handle ?? "?"}${a.status ? ` (${a.status})` : ""}`);
} catch {
  // Optional: the key may not have platforms:read.
}
