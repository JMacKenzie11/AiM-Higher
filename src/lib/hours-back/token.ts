import { createHmac, timingSafeEqual } from "node:crypto";

// A lead's own link and cookie: "<lead id>.<signature>". Signed so a
// lead id alone opens nothing, and nobody can turn one lead's link into
// another's. The key is derived from a secret the server already holds
// (the instance's service key), so there is no new secret to manage;
// rotating that key retires every outstanding link, which is the safe
// direction.

const ID = /^[0-9a-f-]{36}$/;

export function leadKey(serviceKey: string): Buffer {
  return createHmac("sha256", serviceKey).update("hours-back-lead-v1").digest();
}

function sign(id: string, key: Buffer): string {
  return createHmac("sha256", key).update(id).digest("base64url").slice(0, 32);
}

export function signLead(id: string, key: Buffer): string {
  return `${id}.${sign(id, key)}`;
}

export function verifyLead(token: string | null | undefined, key: Buffer): string | null {
  if (!token) return null;
  const [id, sig] = token.split(".");
  if (!id || !sig || !ID.test(id)) return null;
  const want = Buffer.from(sign(id, key));
  const got = Buffer.from(sig);
  return want.length === got.length && timingSafeEqual(want, got) ? id : null;
}

// For counting sign-ups from one address without keeping the address.
export function hashIp(ip: string, key: Buffer): string {
  return createHmac("sha256", key).update("ip:" + ip).digest("base64url").slice(0, 22);
}
