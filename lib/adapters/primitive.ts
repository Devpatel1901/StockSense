// Primitive: the agent's own email inbox (receipts, confirmation codes, approvals by email).
// THIN ADAPTER, written from https://primitive.dev docs. Not run against a live key.
// Without PRIMITIVE_API_KEY (or with PRIMITIVE_MOCK=1) mail is only logged and stored.
import { config } from "../config";
import { read, update, id, now } from "../store";

const API = "https://api.primitive.dev/v1";
// Docs: https://docs.primitive.dev/docs/sending.md · https://docs.primitive.dev/docs/webhook-payload.md
//
// Every Primitive organization starts in the "General" sending group: one-to-one replies to an email it received,
// nothing else (new messages get 403 recipient_not_allowed). So by default the agent only ever replies:
//   - to an owner's email command, with POST /v1/emails/{id}/reply (Primitive threads it and sets "Re:");
//   - with order updates, as a reply in the owner's latest email thread, and only if their last message
//     to the agent was an email. Orders started over iMessage get their updates there.
// Once Primitive support moves the organization to Trusted sending, PRIMITIVE_TRUSTED=1 allows new emails too.

const authHeaders = () => ({ Authorization: `Bearer ${config.primitive.apiKey}`, "Content-Type": "application/json" });
const logOut = (text: string, mocked: boolean) =>
  update((db) => void db.messages.push({ id: id("msg"), channel: "email", direction: "out", text, at: now(), mocked }));

/** A new email. Needs Trusted sending (PRIMITIVE_TRUSTED=1); under General sending Primitive refuses it. */
export async function sendEmail(subject: string, text: string, to = config.primitive.notifyTo): Promise<void> {
  const mocked = config.primitive.mock || !to || !config.primitive.from;
  logOut(`${subject}\n${text}`, mocked);
  if (mocked) {
    console.log(`[primitive:mock] to=${to || "(NOTIFY_EMAIL unset)"} ${subject}`);
    return;
  }
  const res = await fetch(`${API}/send-mail`, {
    method: "POST",
    headers: authHeaders(),
    body: JSON.stringify({ from: config.primitive.from, to, subject, body_text: text }),
  });
  if (!res.ok) console.error(`[primitive] send failed: HTTP ${res.status} ${await res.text()}`);
}

/** Reply to an email the agent received (its Primitive id, em_…). Allowed in every sending group. */
export async function replyEmail(emailId: string, text: string, subject = ""): Promise<void> {
  const mocked = config.primitive.mock;
  logOut(`${subject.startsWith("Re:") ? subject : `Re: ${subject || "your order"}`}\n${text}`, mocked);
  if (mocked) {
    console.log(`[primitive:mock] reply to ${emailId}`);
    return;
  }
  const res = await fetch(`${API}/emails/${encodeURIComponent(emailId)}/reply`, {
    method: "POST",
    headers: authHeaders(),
    body: JSON.stringify({ body_text: text }),
  });
  if (!res.ok) console.error(`[primitive] reply failed: HTTP ${res.status} ${await res.text()}`);
}

/** An agent update by email (cart ready, order placed…). See the sending rules above. */
export async function emailUpdate(subject: string, text: string): Promise<void> {
  if (config.primitive.trusted) return sendEmail(subject, text);
  const db = read();
  if (db.lastInbound !== "email" || !db.emailThread) return; // The owner is on iMessage: the update goes there.
  return replyEmail(db.emailThread.emailId, text, db.emailThread.subject);
}

/** Shape of the `email.received` webhook payload we rely on. */
export type PrimitiveEvent = {
  event: string;
  email?: { id?: string; headers?: { from?: string; subject?: string; message_id?: string | null }; parsed?: { body_text?: string | null } };
};

export type InboundEmail = { id?: string; from: string; subject: string; body: string };

/** Store every inbound email (the agent may need a one-time code from a store), and return it. */
export function recordInboundEmail(evt: PrimitiveEvent): InboundEmail | undefined {
  if (evt.event !== "email.received") return undefined;
  const subject = evt.email?.headers?.subject ?? "";
  const body = evt.email?.parsed?.body_text ?? "";
  const from = evt.email?.headers?.from ?? "";
  update((db) => void db.messages.push({ id: id("msg"), channel: "email", direction: "in", text: `${subject}\n${body}`, from, at: now() }));
  return { id: evt.email?.id, from, subject, body };
}

/** An owner's email command: later updates go back as replies in this thread. */
export function recordOwnerEmail(email: InboundEmail) {
  if (!email.id) return;
  update((db) => {
    db.emailThread = { emailId: email.id!, from: email.from, subject: email.subject, at: now() };
    db.lastInbound = "email";
  });
}

/** "Dev <dev@example.com>" → "dev@example.com". */
export function emailAddress(from: string): string {
  return (from.match(/<([^>]+)>/)?.[1] ?? from).trim().toLowerCase();
}

/**
 * Only owners may command the agent or approve by email. A From header can be forged, so keep
 * spend limits tight and prefer Photon approvals for anything that matters.
 */
export function isEmailOwner(from: string, owners = config.primitive.owners): boolean {
  const addr = emailAddress(from);
  return Boolean(addr) && owners.some((o) => o.trim().toLowerCase() === addr);
}

/** The new text of a reply: drop quoted lines and everything from the "On … wrote:" line down. */
export function replyText(body: string): string {
  const lines: string[] = [];
  for (const line of body.split(/\r?\n/)) {
    if (/^On .+wrote:\s*$/i.test(line.trim()) || /^-{2,}\s*Original Message/i.test(line.trim()) || /^From: /.test(line)) break;
    if (line.trim().startsWith(">")) continue;
    lines.push(line);
  }
  return lines.join("\n").trim();
}

/** Agent tool helper: latest inbound emails (e.g. a one-time code a site just sent). */
export function latestInboundEmails(n = 3) {
  return read().messages.filter((m) => m.channel === "email" && m.direction === "in").slice(-n);
}
