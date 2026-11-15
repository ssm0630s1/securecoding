import { createHash } from "node:crypto";
import bcrypt from "bcrypt";

const BCRYPT_COST = 12;
const LONG_PASSWORD_PREFIX = "secure-board:sha256:";

function bcryptInput(password: string): string {
  // bcrypt consumes at most 72 bytes. Keep all characters significant without
  // rejecting long passwords or changing the existing format of short hashes.
  if (Buffer.byteLength(password, "utf8") > 72 || password.startsWith(LONG_PASSWORD_PREFIX)) {
    return LONG_PASSWORD_PREFIX + createHash("sha256").update(password, "utf8").digest("base64");
  }
  return password;
}

export function hashPassword(password: string): Promise<string> {
  return bcrypt.hash(bcryptInput(password), BCRYPT_COST);
}

export function verifyPassword(password: string, hash: string): Promise<boolean> {
  return bcrypt.compare(bcryptInput(password), hash);
}
