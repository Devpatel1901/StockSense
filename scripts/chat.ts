// Talk to the restock agent from the terminal, as if over iMessage. Same router as Photon and email.
//   npm run chat
// Type what you need ("2 bags of coffee and paper towels"), then changes, "yes" to order, "cancel" or "status".
// The agent's own messages (the cart, the confirmation) appear as they are sent.
// The store must be reachable from Notte's cloud browser: run `npm run dev` behind a tunnel and set APP_URL,
// or point STORE_URL at your team's store.
import readline from "node:readline/promises";
import { read } from "@/lib/store";
import { config } from "@/lib/config";
import { handleInboundText } from "@/lib/inbound";

// The mock channels log every message to the console. Here they're shown in full below, so hide the log lines.
const log = console.log.bind(console);
console.log = (...args: unknown[]) => {
  if (typeof args[0] === "string" && /^\[(photon|primitive):mock\]/.test(args[0])) return;
  log(...args);
};

const show = (who: string, text: string) => log(`\n${who}: ${text.replace(/\n/g, `\n${" ".repeat(who.length + 2)}`)}\n`);

// Print the agent's chat messages as they're recorded (Photon, mocked or live).
let seen = read().messages.length;
setInterval(() => {
  const all = read().messages;
  for (const m of all.slice(seen)) if (m.direction === "out" && m.channel === "photon") show("agent", m.text);
  seen = all.length;
}, 500);

log(`Restock agent · stores: ${config.stores.map((s) => `${s.name} (${s.url})`).join(", ")} · Photon ${config.photon.mock ? "mocked" : "live"}`);
log(`Type what you need, changes, "yes", "cancel", "status". Ctrl+C to quit.`);
const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
for (;;) {
  const line = (await rl.question("you: ")).trim();
  if (!line) continue;
  try {
    show("agent", await handleInboundText(line, "terminal"));
  } catch (e) {
    show("error", e instanceof Error ? e.message : String(e));
  }
}
