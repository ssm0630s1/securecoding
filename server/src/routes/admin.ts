import { Router } from "express";
import { requireAdmin } from "../auth/requireAdmin.js";
import { pool } from "../db/pool.js";
import { positiveId } from "../validation.js";

export const adminRouter = Router();

// R12-3/4/6: server-side session authorization protects every admin route.
// A role string in the query or request body is NEVER evidence of admin access.
adminRouter.use(requireAdmin);

adminRouter.get("/users", async (_req, res) => {
  // R12-5: do not select or serialize password_hash.
  const [rows] = await pool.execute("SELECT id, email, name, role FROM users");
  return res.json(rows);
});

adminRouter.post("/users/:id/role", async (req, res) => {
  const id = positiveId(req.params.id);
  if (id === undefined) return res.status(400).json({ message: "id must be a positive integer" });
  const { role } = req.body ?? {};
  if (role !== "USER" && role !== "ADMIN") {
    return res.status(400).json({ message: "role must be USER or ADMIN" });
  }
  await pool.execute("UPDATE users SET role=? WHERE id=?", [role, id]);
  return res.json({ message: "role changed" });
});
