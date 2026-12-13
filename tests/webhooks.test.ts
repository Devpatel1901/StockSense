import crypto from "node:crypto";
import { describe, expect, it } from "vitest";
import { parseApprovalReply, verifyPrimitiveSignature, verifyStandardWebhook } from "@/lib/adapters/webhooks";

describe("Photon (Standard Webhooks) signature", () => {
  // The published test vector from the Standard Webhooks spec and its reference libraries.
  const vector = {
    secret: "whsec_MfKQ9r8GKYqrTwjUPD8ILPZIo2LaLaSw",
    id: "msg_p5jXN8AQM9LWM0D4loKWxJek",
    ts: "1614265330",
    body: '{"test": 2432232314}',
    sig: "v1,g0hM9SsE+OTPJTGt/tmIKtSyZlE3uFJELVlNIOLJ1OE=",
  };
  const h = (id: string, ts: string, sig: string) => new Headers({ "webhook-id": id, "webhook-timestamp": ts, "webhook-signature": sig });
  it("matches the spec's test vector", () =>
    expect(verifyStandardWebhook(vector.secret, h(vector.id, vector.ts, vector.sig), vector.body, 300, Number(vector.ts))).toBe(true));

  const secret = `whsec_${crypto.randomBytes(24).toString("base64")}`;
  const body = JSON.stringify({ type: "message.received", data: { object: { content: { type: "text", text: "héllo ✓" } } } });
  const ts = String(Math.floor(Date.now() / 1000));
  const sign = (id: string, t: string, b: string, s = secret) =>
    `v1,${crypto.createHmac("sha256", Buffer.from(s.replace(/^whsec_/, ""), "base64")).update(`${id}.${t}.${b}`).digest("base64")}`;

  it("accepts a valid signature, as a string or as raw bytes", () => {
    expect(verifyStandardWebhook(secret, h("evt_1", ts, sign("evt_1", ts, body)), body)).toBe(true);
    expect(verifyStandardWebhook(secret, h("evt_1", ts, sign("evt_1", ts, body)), Buffer.from(body))).toBe(true);
  });
  it("accepts any one of several signatures (secret rotation)", () =>
    expect(verifyStandardWebhook(secret, h("evt_1", ts, `v1,AAAA ${sign("evt_1", ts, body)}`), body)).toBe(true));
  it("rejects a tampered body", () => expect(verifyStandardWebhook(secret, h("evt_1", ts, sign("evt_1", ts, body)), body + " ")).toBe(false));
  it("rejects a different event id", () => expect(verifyStandardWebhook(secret, h("evt_2", ts, sign("evt_1", ts, body)), body)).toBe(false));
  it("rejects the wrong secret", () =>
    expect(verifyStandardWebhook(secret, h("evt_1", ts, sign("evt_1", ts, body, `whsec_${"b".repeat(32)}`)), body)).toBe(false));
  it("rejects an old timestamp", () => expect(verifyStandardWebhook(secret, h("evt_1", "1000", sign("evt_1", "1000", body)), body)).toBe(false));
  it("rejects a signature that isn't v1", () =>
    expect(verifyStandardWebhook(secret, h("evt_1", ts, sign("evt_1", ts, body).replace("v1,", "v2,")), body)).toBe(false));
  it("rejects when the secret is not configured", () => expect(verifyStandardWebhook("", h("evt_1", ts, sign("evt_1", ts, body)), body)).toBe(false));
});

describe("Primitive signature", () => {
  const secret = "s3cret";
  const body = "{}";
  const t = String(Math.floor(Date.now() / 1000));
  const v1 = crypto.createHmac("sha256", secret).update(`${t}.${body}`).digest("hex");
  it("accepts a valid signature", () => expect(verifyPrimitiveSignature(secret, `t=${t},v1=${v1}`, body)).toBe(true));
  it("rejects a wrong one", () => expect(verifyPrimitiveSignature(secret, `t=${t},v1=${"0".repeat(64)}`, body)).toBe(false));
  it("rejects a missing header", () => expect(verifyPrimitiveSignature(secret, null, body)).toBe(false));
});

describe("approval replies", () => {
  it("parses yes with an id", () => expect(parseApprovalReply("yes 3fa9c1")).toEqual({ approve: true, id: "3fa9c1" }));
  it("parses no", () => expect(parseApprovalReply("No")).toEqual({ approve: false, id: undefined }));
  it("ignores other text", () => expect(parseApprovalReply("pay the electric bill")).toBeUndefined());
});
