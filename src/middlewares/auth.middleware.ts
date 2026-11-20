import type { NextFunction, Request, Response } from "express";
import jwt from "jsonwebtoken";
import { env } from "../config/env.js";
import { AppError } from "../utils/errors.js";

interface AccessTokenPayload {
  sub: string;
  type: "access";
}

export function authMiddleware(req: Request, _res: Response, next: NextFunction): void {
  const authHeader = req.header("authorization");
  if (!authHeader || !authHeader.startsWith("Bearer ")) {
    throw new AppError(401, "UNAUTHORIZED", "Thiếu access token xác thực.");
  }

  const token = authHeader.slice(7).trim();
  try {
    const decoded = jwt.verify(token, env.JWT_ACCESS_SECRET) as AccessTokenPayload;
    if (!decoded.sub || decoded.type !== "access") {
      throw new AppError(401, "INVALID_TOKEN", "Access token không hợp lệ.");
    }
    req.userId = decoded.sub;
    next();
  } catch (err) {
    if (err instanceof AppError) {
      throw err;
    }
    throw new AppError(401, "INVALID_TOKEN", "Phiên đăng nhập đã hết hạn hoặc không hợp lệ.");
  }
}

