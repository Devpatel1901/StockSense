// Signature checks for inbound webhooks. Small and dependency-free so they are easy to test.
import crypto from "node:crypto";

const safeEqual = (a: string, b: string) => a.length === b.length && crypto.timingSafeEqual(Buffer.from(a), Buffer.from(b));

/**
 * Standard Webhooks (https://www.standardwebhooks.com), used by Photon: headers `webhook-id`, `webhook-timestamp`,
 * and `webhook-signature` = space-separated `v1,<base64>` entries, each HMAC-SHA256 over `${id}.${timestamp}.${rawBody}`
 * keyed by the base64-decoded part of the `whsec_…` secret. Verify over the exact bytes received, before parsing.
 * https://photon.codes/docs/beta/message-delivery/webhook
 */
export function verifyStandardWebhook(
  secret: string,
  headers: Headers,
  rawBody: string | Uint8Array,
  toleranceSec = 300,
  nowSec = Date.now() / 1000,
): boolean {
  const msgId = headers.get("webhook-id");
  const ts = headers.get("webhook-timestamp");
  const sigs = headers.get("webhook-signature");
  if (!secret || !msgId || !ts || !sigs) return false;
  if (!/^\d+$/.test(ts) || Math.abs(nowSec - Number(ts)) > toleranceSec) return false;
  const key = Buffer.from(secret.replace(/^whsec_/, ""), "base64");
  const expected = crypto
    .createHmac("sha256", key)
    .update(Buffer.concat([Buffer.from(`${msgId}.${ts}.`), Buffer.from(rawBody)]))
    .digest("base64");
  return sigs.split(" ").some((s) => {
    const [version, sig] = s.split(",");
    return version === "v1" && safeEqual(sig ?? "", expected);
  });
}

/** Primitive: header `Primitive-Signature: t=<unix>,v1=<hex HMAC-SHA256 of "<t>.<rawBody>">`. */
export function verifyPrimitiveSignature(secret: string, header: string | null, rawBody: string, toleranceSec = 300): boolean {
  if (!secret || !header) return false;
  const parts = Object.fromEntries(header.split(",").map((p) => p.trim().split("=") as [string, string]));
  if (!parts.t || !parts.v1) return false;
  if (Math.abs(Date.now() / 1000 - Number(parts.t)) > toleranceSec) return false;
  const expected = crypto.createHmac("sha256", secret).update(`${parts.t}.${rawBody}`).digest("hex");
  return safeEqual(parts.v1, expected);
}

/** "yes 3fa9c1" / "no 3fa9c1" / "approve" → decision. Used by both Photon and email replies. */
export function parseApprovalReply(text: string): { approve: boolean; id?: string } | undefined {
  const m = text.trim().match(/^(yes|y|approve|ok|no|n|deny|reject)\b\s*([a-z0-9_]+)?/i);
  if (!m) return undefined;
  return { approve: /^(yes|y|approve|ok)$/i.test(m[1]), id: m[2] };
}
