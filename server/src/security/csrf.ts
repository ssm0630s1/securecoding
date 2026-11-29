import { randomBytes, timingSafeEqual } from "node:crypto";
import type { Request, RequestHandler } from "express";

// CSRF tokens are separate from the session cookie and never stored in a browser cookie.
export function getOrCreateCsrfToken(req: Request): string {
  if (!req.session.csrfToken) {
    req.session.csrfToken = randomBytes(32).toString("hex");
  }
  return req.session.csrfToken;
}

function sameToken(supplied: string, expected: string): boolean {
  if (!/^[a-f0-9]{64}$/.test(supplied) || !/^[a-f0-9]{64}$/.test(expected)) return false;
  const received = Buffer.from(supplied, "hex");
  const stored = Buffer.from(expected, "hex");
  return received.length === stored.length && timingSafeEqual(received, stored);
}

const MUTATION_METHODS = new Set(["POST", "PUT", "PATCH", "DELETE"]);
const ANONYMOUS_WRITES = new Set(["/api/auth/login", "/api/auth/register"]);

/**
 * Applied to every state-changing API request in app.ts.
 * Anonymous protected endpoints still reach requireAuth and return 401,
 * whereas registration/login must supply a CSRF token as well.
 */
export const requireCsrf: RequestHandler = (req, res, next) => {
  if (!req.path.startsWith("/api/") || !MUTATION_METHODS.has(req.method)) {
    return next();
  }
  if (!req.session.user && !ANONYMOUS_WRITES.has(req.path)) {
    return next();
  }
  const supplied = req.get("X-CSRF-Token");
  const expected = req.session.csrfToken;
  if (!supplied || !expected || !sameToken(supplied, expected)) {
    res.status(403).json({ message: "invalid CSRF token" });
    return;
  }
  next();
};
