import type { RequestHandler } from "express";

export const requireAdmin: RequestHandler = (req, res, next) => {
  const user = req.session.user;
  if (!user) {
    res.status(401).json({ message: "로그인이 필요합니다." });
    return;
  }
  if (user.role !== "ADMIN") {
    res.status(403).json({ message: "admin only" });
    return;
  }
  next();
};
