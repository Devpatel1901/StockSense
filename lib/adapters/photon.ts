// Photon (beta platform, app.beta.photon.codes): talk to your agent over iMessage.
// Inbound: Photon POSTs a signed `message.received` event (Standard Webhooks) to app/api/photon/webhook.
//   Docs: https://photon.codes/docs/beta/message-delivery/webhook · .../event-types
// Outbound: POST {PHOTON_API_URL}/v1/projects/{projectId}/messages into the conversation the owner last texted from.
//   Docs: https://photon.codes/docs/beta/get-started/send-messages
// A shared iMessage line can't start a conversation: the owner texts the agent's line first, then it can reply any time.
// Without PHOTON_PROJECT_ID + PHOTON_API_KEY (or with PHOTON_MOCK=1) messages are only logged and stored.
import crypto from "node:crypto";
import { config } from "../config";
import { read, update, id, now } from "../store";

type PhotonUser = { id?: string; handle?: string; kind?: string };
export type PhotonMessage = {
  id?: string;
  platform?: string;
  status?: string;
  content?: { type?: string; format?: string; text?: string };
  sentBy?: PhotonUser;
  receivedBy?: PhotonUser;
  space?: { id?: string; kind?: string };
};
/** The webhook body: the event itself, not wrapped. Only the fields we read; Photon sends more. */
export type PhotonEvent = { id?: string; type?: string; data?: { projectId?: string; object?: PhotonMessage } };

export type PhotonInbound = {
  /** Message id (pho_msg_…). */
  id: string;
  text: string;
  /** The sender's phone number or Apple Account email: what PHOTON_OWNERS is matched against. */
  from: string;
  /** The conversation (pho_spc_…) replies go to. */
  spaceId: string;
  /** The agent's own user (pho_usr_…) that received it: replies are sent as this user. */
  agentId?: string;
  platform: string;
};

/** A text message a person sent to the agent, or undefined for anything else (reactions, attachments, other events). */
export function parsePhotonEvent(evt: PhotonEvent): PhotonInbound | undefined {
  const m = evt.data?.object;
  if (evt.type !== "message.received" || !m?.id) return undefined;
  if (m.sentBy?.kind && m.sentBy.kind !== "human") return undefined;
  const text = m.content?.type === "text" ? m.content.text?.trim() : undefined;
  const from = m.sentBy?.handle ?? m.sentBy?.id;
  const spaceId = m.space?.id;
  if (!text || !from || !spaceId) return undefined;
  return { id: m.id, text, from, spaceId, agentId: m.receivedBy?.id, platform: m.platform ?? "imessage" };
}

const normalize = (handle: string) => handle.trim().toLowerCase().replace(/[\s().-]/g, "");

/**
 * Only the people in PHOTON_OWNERS may command the agent. (A shared line only forwards the handle it was
 * assigned to, but a dedicated line takes anyone's messages.) With no owners set, live mode refuses
 * everyone; mock mode (local testing) lets anyone through.
 */
export function isPhotonOwner(handle: string, owners = config.photon.owners, mock = config.photon.mock): boolean {
  if (!owners.length) return mock;
  return owners.some((o) => normalize(o) === normalize(handle));
}

/** True the first time an id is seen. Photon retries deliveries, and a retry must not start a second run. */
export function markPhotonSeen(messageId: string): boolean {
  return update((db) => {
    const seen = (db.photonSeen ??= []);
    if (seen.includes(messageId)) return false;
    seen.push(messageId);
    if (seen.length > 500) seen.splice(0, seen.length - 500);
    return true;
  });
}

/** Store the message and remember the conversation, so the agent's updates go back to it. */
export function recordPhotonInbound(msg: PhotonInbound) {
  update((db) => {
    db.photonSpace = { spaceId: msg.spaceId, agentId: msg.agentId ?? db.photonSpace?.agentId, handle: msg.from, platform: msg.platform };
    db.lastInbound = "photon";
    db.messages.push({ id: id("msg"), channel: "photon", direction: "in", text: msg.text, from: msg.from, at: now() });
  });
}

/** One call to Photon's REST API. */
export async function photonApi(path: string, init: { method?: string; body?: unknown } = {}): Promise<Response> {
  const p = config.photon;
  return fetch(`${p.apiUrl}/v1/projects/${p.projectId}${path}`, {
    method: init.method ?? "GET",
    headers: {
      Authorization: `Bearer ${p.apiKey}`,
      "Photon-Version": p.apiVersion,
      ...(init.body !== undefined ? { "Content-Type": "application/json", "Idempotency-Key": crypto.randomUUID() } : {}),
    },
    body: init.body !== undefined ? JSON.stringify(init.body) : undefined,
    signal: AbortSignal.timeout(15_000),
  });
}

/** The agent's own user, if an event didn't carry it: the project's agent user on the platform. */
async function findAgentId(platform: string): Promise<string | undefined> {
  const res = await photonApi(`/users?platform=${encodeURIComponent(platform)}&pageSize=100`);
  if (!res.ok) return undefined;
  const body = (await res.json()) as { users?: PhotonUser[]; data?: PhotonUser[] };
  return (body.users ?? body.data ?? []).find((u) => u.kind === "agent")?.id;
}

export async function sendPhoton(body: string): Promise<void> {
  const mocked = config.photon.mock;
  update((db) => void db.messages.push({ id: id("msg"), channel: "photon", direction: "out", text: body, at: now(), mocked }));
  if (mocked) {
    console.log(`[photon:mock] ${body.slice(0, 120)}`);
    return;
  }
  const conv = read().photonSpace;
  if (!conv) {
    console.error("[photon] can't send yet: text the agent's iMessage line first (a shared line can't start a conversation).");
    return;
  }
  try {
    const agentId = conv.agentId ?? config.photon.agentId ?? (await findAgentId(conv.platform));
    if (!agentId) {
      console.error("[photon] can't send: no agent user found. Set PHOTON_AGENT_ID (pho_usr_…) from the dashboard.");
      return;
    }
    const res = await photonApi("/messages", {
      method: "POST",
      body: { spaceId: conv.spaceId, senderId: agentId, content: { type: "text", format: "plain", text: body } },
    });
    if (!res.ok) console.error(`[photon] send failed: HTTP ${res.status} ${(await res.text()).slice(0, 300)}`);
  } catch (e) {
    console.error(`[photon] send failed: ${e instanceof Error ? e.message : String(e)}`);
  }
}
