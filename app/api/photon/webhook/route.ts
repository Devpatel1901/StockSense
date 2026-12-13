// Photon inbound (beta): an owner texts "paper towels and milk", "yes", "status" to the agent's iMessage line.
// Photon waits at most 20 s and retries on timeouts, 404, 429 and 5xx, so: verify, answer at once, do the work after.
import { after } from "next/server";
import { config } from "@/lib/config";
import { verifyStandardWebhook } from "@/lib/adapters/webhooks";
import { isPhotonOwner, markPhotonSeen, parsePhotonEvent, recordPhotonInbound, sendPhoton, type PhotonEvent } from "@/lib/adapters/photon";
import { handleInboundText } from "@/lib/inbound";

export const runtime = "nodejs";

export async function POST(req: Request) {
  const raw = Buffer.from(await req.arrayBuffer());
  // 400, not 401: Photon doesn't retry other 4xx, and a bad signature won't get better on retry.
  if (!config.photon.mock && !verifyStandardWebhook(config.photon.webhookSecret, req.headers, raw)) {
    console.warn("[photon] rejected a delivery: bad signature (check PHOTON_WEBHOOK_SECRET)");
    return new Response("bad signature", { status: 400 });
  }

  let evt: PhotonEvent;
  try {
    evt = JSON.parse(raw.toString("utf8"));
  } catch {
    return new Response("bad json", { status: 400 });
  }
  const msg = parsePhotonEvent(evt);
  // Not a text message from a person (delivery receipts, reactions, attachments): acknowledge so Photon doesn't retry.
  if (!msg) return Response.json({ ok: true, ignored: evt.type ?? "unknown event" });
  // Strangers get no reply, so they learn nothing about the agent.
  if (!isPhotonOwner(msg.from)) {
    console.warn(`[photon] ignored a message from ${msg.from}: not in PHOTON_OWNERS`);
    return Response.json({ ok: true, ignored: "sender" });
  }
  // The webhook-id header is the event id and stays the same on retries; the message id is the fallback.
  if (!markPhotonSeen(req.headers.get("webhook-id") ?? evt.id ?? msg.id)) return Response.json({ ok: true, duplicate: true });

  recordPhotonInbound(msg);
  after(async () => {
    try {
      await sendPhoton(await handleInboundText(msg.text, `photon:${msg.from}`));
    } catch (e) {
      console.error("[photon] handling failed:", e instanceof Error ? e.message : e);
      await sendPhoton("Something went wrong on my side. Check the app logs.").catch(() => {});
    }
  });
  return Response.json({ ok: true });
}
