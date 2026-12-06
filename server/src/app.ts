import "dotenv/config";
import express from "express";
import session from "express-session";
import cookieParser from "cookie-parser";
import multer from "multer";

import { authRouter } from "./routes/auth.js";
import { postRouter } from "./routes/posts.js";
import { commentRouter } from "./routes/comments.js";
import { adminRouter } from "./routes/admin.js";
import { fileRouter } from "./routes/files.js";
import { requireCsrf } from "./security/csrf.js";

export const SESSION_COOKIE_NAME = "connect.sid";

export function createApp() {
  const sessionSecret = process.env.SESSION_SECRET;
  const dbPassword = process.env.DB_PASSWORD;
  if (!sessionSecret || !dbPassword) {
    throw new Error("Required configuration missing");
  }
  const isProduction = process.env.NODE_ENV === "production";
  const app = express();

  // Trust the proxy only when it has been explicitly configured by the deployer.
  if (isProduction && process.env.TRUST_PROXY === "1") app.set("trust proxy", 1);

  app.disable("x-powered-by");
  app.use(express.json());
  app.use(express.urlencoded({ extended: true }));
  app.use(cookieParser());

  // Do not log request bodies, cookies, query values, or raw session identifiers.
  app.use((req, res, next) => {
    res.on("finish", () => {
      console.info(JSON.stringify({ event: "request_completed", method: req.method, status: res.statusCode }));
    });
    next();
  });

  app.use(session({
    name: SESSION_COOKIE_NAME,
    secret: sessionSecret,
    resave: false,
    saveUninitialized: false,
    cookie: { httpOnly: true, sameSite: "lax", secure: isProduction, path: "/" }
  }));

  // Clear the old (insecure) client-readable user/role cookie from earlier weeks.
  app.use((req, res, next) => {
    if (req.cookies?.lastLoginUser) res.clearCookie("lastLoginUser", { path: "/" });
    next();
  });

  app.get("/api/health", (_req, res) => res.json({ ok: true }));
  app.use(requireCsrf);
  app.use("/api/auth", authRouter);
  app.use("/api/posts/:postId/comments", commentRouter);
  app.use("/api/posts", postRouter);
  app.use("/api/admin", adminRouter);
  app.use("/api/files", fileRouter);

  app.use((err: unknown, _req: express.Request, res: express.Response, next: express.NextFunction) => {
    if (res.headersSent) return next(err);
    const statusCandidate = (err as { status?: number; statusCode?: number } | null)?.status
      ?? (err as { statusCode?: number } | null)?.statusCode;
    // R14-1/2: turn Multer's unsafe/oversized file errors into safe 4xx messages.
    const oversized = err instanceof multer.MulterError && err.code === "LIMIT_FILE_SIZE";
    const invalidType = err instanceof Error && err.message === "INVALID_TYPE";
    const status = oversized ? 413 : invalidType || statusCandidate === 400 ? 400 : 500;
    // Avoid logging err, stack traces, paths, SQL statements or secret values.
    console.error(JSON.stringify({ event: "request_failed", status }));
    res.status(status).json({ message:
      status === 413 ? "파일 크기 제한 초과" :
      invalidType ? "허용되지 않은 파일 형식" :
      status === 400 ? "Bad request" : "Internal server error"
    });
  });

  return app;
}
