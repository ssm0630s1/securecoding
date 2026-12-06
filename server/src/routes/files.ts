import { randomUUID } from "node:crypto";
import { Router } from "express";
import multer from "multer";
import path from "node:path";
import fs from "node:fs";
import type { ResultSetHeader, RowDataPacket } from "mysql2";
import { requireAuth } from "../auth/requireAuth.js";
import { pool } from "../db/pool.js";
import { positiveId } from "../validation.js";

export const fileRouter = Router();

const uploadDir = path.resolve(process.cwd(), "uploads");
const MAX_FILE_SIZE = 5 * 1024 * 1024; // R14-1: exactly 5 MiB is allowed
const ALLOWED_EXTENSIONS = new Set([".jpg", ".jpeg", ".png", ".gif", ".pdf", ".txt"]);
fs.mkdirSync(uploadDir, { recursive: true });

/**
 * Browser multipart filenames may arrive decoded as Latin-1 by Busboy.
 * Keep the human-readable original name only in DB metadata, NEVER as a disk path.
 */
function originalFileName(original: string): string {
  const decoded = Buffer.from(original, "latin1").toString("utf8");
  const readable = decoded.includes("\uFFFD") ? original : decoded;
  return path.win32.basename(path.posix.basename(readable)).replace(/[\x00-\x1f\x7f]/g, "");
}

function extensionFor(original: string): string {
  return path.extname(originalFileName(original)).toLowerCase();
}

function isWithinUploadDir(relative: string): boolean {
  return relative !== "" && relative !== ".." &&
    !relative.startsWith(".." + path.sep) && !path.isAbsolute(relative);
}

// R14-5: preserve old, safe timestamp filenames but reject separators and special components.
function safeStoredName(name: string): boolean {
  return name.length > 0 && name.length <= 255 && name !== "." && name !== ".." &&
    !/[\\/\x00-\x1f\x7f]/.test(name) && path.basename(name) === name;
}

const upload = multer({
  storage: multer.diskStorage({
    destination: (_req, _file, cb) => cb(null, uploadDir),
    filename: (_req, file, cb) => {
      file.originalname = originalFileName(file.originalname);
      // R14-3: filesystem names never depend on the supplied original basename.
      cb(null, `${randomUUID()}${extensionFor(file.originalname)}`);
    }
  }),
  // Busboy can mark a file as limited at the exact configured boundary.
  // Give it one extra byte, then enforce the inclusive 5MiB limit ourselves.
  limits: { fileSize: MAX_FILE_SIZE + 1 },
  fileFilter: (_req, file, cb) => {
    if (!ALLOWED_EXTENSIONS.has(extensionFor(file.originalname))) {
      return cb(new Error("INVALID_TYPE"));
    }
    cb(null, true);
  }
});

// The global CSRF middleware in app.ts runs BEFORE this router (R13-5).
fileRouter.post("/upload", requireAuth, upload.single("file"), async (req, res, next) => {
  const file = req.file;
  if (!file) return res.status(400).json({ message: "no file" });
  if (file.size > MAX_FILE_SIZE) {
    await fs.promises.rm(file.path, { force: true });
    return res.status(413).json({ message: "파일 크기 제한 초과" });
  }

  const postId = positiveId(req.body?.postId);
  if (postId === undefined) {
    await fs.promises.rm(file.path, { force: true });
    return res.status(400).json({ message: "postId must be a positive integer" });
  }

  try {
    // R10-1: bind every external value as a SQL parameter.
    const [result] = await pool.execute<ResultSetHeader>(
      "INSERT INTO attachments(post_id, user_id, original_name, stored_name, mime_type, size) VALUES (?, ?, ?, ?, ?, ?)",
      [postId, req.session.user!.id, file.originalname, file.filename, file.mimetype, file.size]
    );
    // R14-4: never return Multer's file object (path / destination).
    return res.json({ message: "uploaded", fileId: result.insertId });
  } catch (err) {
    // Failed DB inserts should not leave orphan files in uploads/.
    await fs.promises.rm(file.path, { force: true }).catch(() => {});
    return next(err);
  }
});

interface AttachmentRow extends RowDataPacket {
  id: number;
  post_id: number;
  stored_name: string;
  original_name: string;
}

fileRouter.get("/download", requireAuth, async (req, res, next) => {
  const name = req.query.name;
  if (typeof name !== "string" || name.length === 0) {
    return res.status(400).json({ message: "name must be a non-empty string" });
  }
  if (!safeStoredName(name)) return res.sendStatus(404);

  try {
    // R14-5/6: resolve through an existing DB attachment AND its parent post.
    // This starter has PUBLIC posts: every logged-in user may read any existing post.
    // Do not introduce a fictitious private-post policy or restrict to only the owner.
    const [rows] = await pool.execute<AttachmentRow[]>(
      `SELECT a.id, a.post_id, a.stored_name, a.original_name
       FROM attachments a JOIN posts p ON p.id = a.post_id
       WHERE a.stored_name = ? LIMIT 1`,
      [name]
    );
    const attachment = rows[0];
    if (!attachment || !safeStoredName(attachment.stored_name)) return res.sendStatus(404);

    const base = await fs.promises.realpath(uploadDir);
    const target = path.resolve(base, attachment.stored_name);
    if (!isWithinUploadDir(path.relative(base, target))) return res.sendStatus(404);

    let resolved: string;
    try {
      // Unlike path.resolve alone, realpath also blocks symbolic-link escapes.
      resolved = await fs.promises.realpath(target);
      if (!isWithinUploadDir(path.relative(base, resolved))) return res.sendStatus(404);
      if (!(await fs.promises.stat(resolved)).isFile()) return res.sendStatus(404);
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === "ENOENT") return res.sendStatus(404);
      return next(err);
    }

    // R14-7: res.download always sets Content-Disposition: attachment.
    const downloadName = originalFileName(attachment.original_name) || "download";
    res.download(resolved, downloadName, err => {
      if (!err) return;
      if (res.headersSent) return next(err);
      if ((err as NodeJS.ErrnoException).code === "ENOENT") return res.sendStatus(404);
      return next(err);
    });
  } catch (err) {
    return next(err);
  }
});
