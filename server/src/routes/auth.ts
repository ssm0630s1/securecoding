import { Router } from "express";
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

authRouter.post("/login", async (req, res) => {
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
    req.session.user = safeUser;
    res.cookie("lastLoginUser", JSON.stringify(safeUser), { httpOnly: false });
    return res.json(safeUser);
  });
});

authRouter.get("/me", (req, res) => {
  if (!req.session.user) {
    return res.status(401).json({ message: "not logged in" });
  }
  return res.json(req.session.user);
});

authRouter.post("/logout", (req, res) => {
  req.session.destroy(() => res.json({ message: "logout" }));
});
