import { Router } from "express";
import type { RowDataPacket } from "mysql2";
import { requireAuth } from "../auth/requireAuth.js";
import { pool } from "../db/pool.js";
import { boundedText, positiveId } from "../validation.js";

export const commentRouter = Router({ mergeParams: true });

commentRouter.get("/", async (req, res) => {
  const postId = positiveId((req.params as Record<string, string>).postId);
  if (postId === undefined) return res.status(400).json({ message: "postId must be a positive integer" });

  const [rows] = await pool.execute(
    `SELECT c.id, c.user_id, c.content, c.created_at, u.name AS authorName
     FROM comments c JOIN users u ON c.user_id=u.id
     WHERE c.post_id=?
     ORDER BY c.id`,
    [postId]
  );
  res.json(rows);
});

commentRouter.post("/", requireAuth, async (req, res) => {
  const postId = positiveId((req.params as Record<string, string>).postId);
  if (postId === undefined) return res.status(400).json({ message: "postId must be a positive integer" });

  const { content } = req.body ?? {};
  if (!boundedText(content, 500)) {
    return res.status(400).json({ message: "content must be a string of 1 to 500 characters" });
  }
  await pool.execute(
    "INSERT INTO comments(post_id, user_id, content) VALUES (?, ?, ?)",
    [postId, req.session.user!.id, content]
  );
  res.json({ message: "created" });
});

commentRouter.delete("/:commentId", requireAuth, async (req, res) => {
  const params = req.params as Record<string, string>;
  const postId = positiveId(params.postId);
  const commentId = positiveId(params.commentId);
  if (postId === undefined || commentId === undefined) {
    return res.status(400).json({ message: "postId and commentId must be positive integers" });
  }

  // Check both the comment owner and parent post; do not trust the URL alone.
  const [owners] = await pool.execute<RowDataPacket[]>(
    "SELECT user_id FROM comments WHERE id=? AND post_id=?",
    [commentId, postId]
  );
  if (owners.length === 0) return res.status(404).json({ message: "not found" });
  const me = req.session.user!;
  if (owners[0].user_id !== me.id && me.role !== "ADMIN") {
    return res.status(403).json({ message: "forbidden" });
  }
  await pool.execute("DELETE FROM comments WHERE id=? AND post_id=?", [commentId, postId]);
  res.json({ message: "deleted" });
});
