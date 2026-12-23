import { createHash, randomBytes, scrypt, timingSafeEqual } from "node:crypto";

const KEY_BYTES = 32;
const PARAMS = { N: 2 ** 15, r: 8, p: 3, maxmem: 64 * 1024 * 1024 };

const derive = (password: string, salt: Buffer) =>
  new Promise<Buffer>((resolve, reject) => {
    scrypt(password.normalize("NFKC"), salt, KEY_BYTES, PARAMS, (error, key) =>
      error ? reject(error) : resolve(key),
    );
  });

export async function hashPassword(password: string): Promise<string> {
  const salt = randomBytes(16);
  return `scrypt$${salt.toString("base64url")}$${(await derive(password, salt)).toString("base64url")}`;
}

const UNUSED_SALT = randomBytes(16);

/** Does the same work when there is no account, so response time does not reveal which emails exist. */
export async function verifyPassword(password: string, stored: string | null | undefined): Promise<boolean> {
  const [, salt, key] = stored?.split("$") ?? [];
  const actual = await derive(password, salt ? Buffer.from(salt, "base64url") : UNUSED_SALT);
  if (!key) return false;
  const expected = Buffer.from(key, "base64url");
  return expected.length === actual.length && timingSafeEqual(actual, expected);
}

export const newToken = () => `twg_${randomBytes(32).toString("base64url")}`;
export const hashToken = (token: string) => createHash("sha256").update(token).digest("hex");
