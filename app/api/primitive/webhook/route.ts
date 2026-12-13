// Primitive inbound email. Every email is stored for the agent (check_inbox: one-time codes, receipts).
// Emails from an owner are also commands: a new order, a change, "yes" to buy, "cancel", "status".
// The reply goes back by email. Work happens after the response, so slow runs never time out the webhook.
import { after } from "next/server";
import { config } from "@/lib/config";
import { verifyPrimitiveSignature } from "@/lib/adapters/webhooks";
import { isEmailOwner, recordInboundEmail, recordOwnerEmail, replyEmail, replyText, sendEmail, type PrimitiveEvent } from "@/lib/adapters/primitive";
import { handleInboundText } from "@/lib/inbound";

export const runtime = "nodejs";

export async function POST(req: Request) {
  const raw = await req.text();
  if (!config.primitive.mock && !verifyPrimitiveSignature(config.primitive.webhookSecret, req.headers.get("primitive-signature"), raw))
    return new Response("bad signature", { status: 401 });
  let evt: PrimitiveEvent;
  try {
    evt = JSON.parse(raw);
  } catch {
    return new Response("bad json", { status: 400 });
  }
  const email = recordInboundEmail(evt);
  if (!email) return Response.json({ ok: true });
  // Stores, newsletters and strangers can email the agent's address too. They never get to command it.
  if (!isEmailOwner(email.from)) return Response.json({ ok: true, stored: true });

  const text = replyText(email.body);
  if (!text) return Response.json({ ok: true, stored: true });
  recordOwnerEmail(email);
  after(async () => {
    try {
      const answer = await handleInboundText(text, `email:${email.from}`);
      // A real reply (Primitive threads it): the only kind of email General sending allows.
      if (email.id) await replyEmail(email.id, answer, email.subject);
      else await sendEmail(email.subject.startsWith("Re:") ? email.subject : `Re: ${email.subject || "your order"}`, answer);
    } catch (e) {
      console.error("[primitive] handling failed:", e instanceof Error ? e.message : e);
    }
  });
  return Response.json({ ok: true });
}
