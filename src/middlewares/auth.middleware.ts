import type { NextFunction, Request, Response } from "express";
import { verifyToken } from "../modules/auth/auth.tokens.js";
import { AppError } from "../utils/errors.js";

export function authMiddleware(req: Request, _res: Response, next: NextFunction): void {
  const authHeader = req.header("authorization");
  if (!authHeader || !authHeader.startsWith("Bearer ")) {
    throw new AppError(401, "UNAUTHORIZED", "Thiếu access token xác thực.");
  }

  const token = authHeader.slice(7).trim();
  const decoded = verifyToken(token, "access");
  req.userId = decoded.sub;
  next();
}

