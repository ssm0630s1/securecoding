import { Router } from "express";
import type { ResultSetHeader, RowDataPacket } from "mysql2";
import { requireAuth } from "../auth/requireAuth.js";
import { pool } from "../db/pool.js";
import { boundedText, positiveId } from "../validation.js";

export const postRouter = Router();

postRouter.get("/", async (req, res) => {
  const raw = req.query.q;
  if (raw !== undefined && typeof raw !== "string") {
    return res.status(400).json({ message: "q must be a string" });
  }
  const q = raw ?? "";
  if (Array.from(q).length > 50) {
    return res.status(400).json({ message: "q is too long" });
  }

  const [rows] = await pool.execute(
    `SELECT p.id, p.user_id, p.title, p.content, p.created_at, u.name AS authorName
     FROM posts p JOIN users u ON p.user_id=u.id
     WHERE p.title LIKE ?
     ORDER BY p.id DESC`,
    [`%${q}%`]
  );
  res.json(rows);
});

postRouter.get("/:id", async (req, res) => {
  const id = positiveId(req.params.id);
  if (id === undefined) return res.status(400).json({ message: "id must be a positive integer" });

  const [rows] = await pool.execute<RowDataPacket[]>(
    `SELECT p.*, u.name AS authorName
     FROM posts p JOIN users u ON p.user_id=u.id
     WHERE p.id=?`,
    [id]
  );
  if (rows.length === 0) return res.status(404).json({ message: "not found" });

  const [attachments] = await pool.execute(
    "SELECT id, original_name, stored_name, size FROM attachments WHERE post_id=?",
    [id]
  );
  res.json({ ...rows[0], attachments });
});

postRouter.post("/", requireAuth, async (req, res) => {
  const { title, content } = req.body ?? {};
  if (!boundedText(title, 100)) {
    return res.status(400).json({ message: "title must be a string of 1 to 100 characters" });
  }
  if (!boundedText(content, 5000)) {
    return res.status(400).json({ message: "content must be a string of 1 to 5000 characters" });
  }

  // R12-2: the author is always the authenticated session user. Ignore body.userId.
  const [result] = await pool.execute<ResultSetHeader>(
    "INSERT INTO posts(user_id, title, content) VALUES (?, ?, ?)",
    [req.session.user!.id, title, content]
  );
  res.json({ message: "created", id: result.insertId });
});

postRouter.put("/:id", requireAuth, async (req, res) => {
  const id = positiveId(req.params.id);
  if (id === undefined) return res.status(400).json({ message: "id must be a positive integer" });

  const { title, content } = req.body ?? {};
  if (!boundedText(title, 100)) {
    return res.status(400).json({ message: "title must be a string of 1 to 100 characters" });
  }
  if (!boundedText(content, 5000)) {
    return res.status(400).json({ message: "content must be a string of 1 to 5000 characters" });
  }
  // R12-1: verify the owner before changing an existing post.
  const [owners] = await pool.execute<RowDataPacket[]>(
    "SELECT user_id FROM posts WHERE id=?", [id]
  );
  if (owners.length === 0) return res.status(404).json({ message: "not found" });
  const me = req.session.user!;
  if (owners[0].user_id !== me.id && me.role !== "ADMIN") {
    return res.status(403).json({ message: "forbidden" });
  }
  await pool.execute("UPDATE posts SET title=?, content=? WHERE id=?", [title, content, id]);
  res.json({ message: "updated" });
});

postRouter.delete("/:id", requireAuth, async (req, res) => {
  const id = positiveId(req.params.id);
  if (id === undefined) return res.status(400).json({ message: "id must be a positive integer" });

  const [owners] = await pool.execute<RowDataPacket[]>(
    "SELECT user_id FROM posts WHERE id=?", [id]
  );
  if (owners.length === 0) return res.status(404).json({ message: "not found" });
  const me = req.session.user!;
  if (owners[0].user_id !== me.id && me.role !== "ADMIN") {
    return res.status(403).json({ message: "forbidden" });
  }
  await pool.execute("DELETE FROM posts WHERE id=?", [id]);
  res.json({ message: "deleted" });
});
