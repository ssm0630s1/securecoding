import { Router } from "express";
import { getOrCreateCsrfToken } from "../security/csrf.js";
import { requireAuth } from "../auth/requireAuth.js";
import type { RowDataPacket } from "mysql2";
import { clearLoginFailures, inLoginOrder, lockSecondsRemaining, recordLoginFailure } from "../auth/loginAttempts.js";
import { hashPassword, verifyPassword } from "../auth/password.js";
import { pool } from "../db/pool.js";
import { boundedText } from "../validation.js";

interface LoginRow extends RowDataPacket {
  id: number;
  email: string;
  name: string;
  role: string;
  password_hash: string;
}

const LOGIN_ERROR = { message: "이메일 또는 비밀번호가 올바르지 않습니다" };
// An independently generated bcrypt hash for the password check of a missing account.
const DUMMY_HASH = "$2b$12$/ntHks3T/xLrGTwc8Twnf.yKszq2aA4.Uocd2l16FxxtZZcHnKhsG";

export const authRouter = Router();

// A GET endpoint intentionally creates an anonymous session when needed.
// The token is returned in JSON, NOT in a cookie, and never cached.
authRouter.get("/csrf", (req, res, next) => {
  const token = getOrCreateCsrfToken(req);
  req.session.save(err => {
    if (err) return next(err);
    res.set("Cache-Control", "no-store").json({ csrfToken: token });
  });
});

authRouter.post("/register", async (req, res) => {
  const { email, password, name } = req.body ?? {};
  if (typeof email !== "string" || typeof password !== "string") {
    return res.status(400).json({ message: "email and password must be strings" });
  }
  if (Array.from(password).length < 8) {
    return res.status(400).json({ message: "비밀번호는 8자 이상이어야 합니다." });
  }
  if (!boundedText(name, 30)) {
    return res.status(400).json({ message: "name must be a string of 1 to 30 characters" });
  }

  await pool.execute(
    "INSERT INTO users(email, password_hash, name, role) VALUES (?, ?, ?, 'USER')",
    [email.trim(), await hashPassword(password), name]
  );

  res.json({ message: "registered" });
});

authRouter.post("/login", async (req, res, next) => {
  const { email, password } = req.body ?? {};
  if (typeof email !== "string" || typeof password !== "string") {
    return res.status(400).json({ message: "email and password must be strings" });
  }

  const normalizedEmail = email.trim().toLowerCase();
  const [rows] = await pool.execute<LoginRow[]>(
    "SELECT id, email, name, role, password_hash FROM users WHERE email=?",
    [normalizedEmail]
  );
  const user = rows[0];
  // MySQL may consider more email variants equivalent than lowercasing alone.
  const key = user ? `user:${user.id}` : `missing:${normalizedEmail}`;

  return inLoginOrder(key, async () => {
    const retryAfter = lockSecondsRemaining(key);
    if (retryAfter > 0) {
      return res.set("Retry-After", String(retryAfter)).status(429)
        .json({ message: "잠시 후 다시 시도해 주세요." });
    }

    const hasBcryptHash = user && /^\$2[ab]\$\d{2}\$[./A-Za-z0-9]{53}$/.test(user.password_hash);
    const valid = await verifyPassword(password, hasBcryptHash ? user.password_hash : DUMMY_HASH);
    if (!user || !hasBcryptHash || !valid) {
      recordLoginFailure(key);
      return res.status(401).json(LOGIN_ERROR);
    }

    clearLoginFailures(key);
    const safeUser = { id: user.id, email: user.email, name: user.name, role: user.role };
    // Replace the pre-login session so its old ID and CSRF token cannot be reused.
    return new Promise<void>(resolve => {
      req.session.regenerate(err => {
        if (err) { next(err); return resolve(); }
        req.session.user = safeUser;
        req.session.save(saveErr => {
          if (saveErr) { next(saveErr); return resolve(); }
          res.clearCookie("lastLoginUser", { path: "/" });
          res.json(safeUser);
          resolve();
        });
      });
    });
  });
});

authRouter.get("/me", (req, res) => {
  if (!req.session.user) {
    return res.status(401).json({ message: "not logged in" });
  }
  return res.json(req.session.user);
});

authRouter.post("/logout", requireAuth, (req, res, next) => {
  req.session.destroy(err => {
    if (err) return next(err);
    res.clearCookie("connect.sid", { path: "/", sameSite: "lax", secure: process.env.NODE_ENV === "production" });
    res.clearCookie("lastLoginUser", { path: "/" });
    return res.json({ message: "logout" });
  });
});
