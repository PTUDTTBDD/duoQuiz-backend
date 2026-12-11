import { createHmac, randomBytes } from "node:crypto";
import jwt from "jsonwebtoken";
import { env } from "../../config/env.js";
import { AppError } from "../../utils/errors.js";

type TokenType = "access" | "refresh" | "password_reset";
interface TokenPayload extends jwt.JwtPayload {
  sub: string;
  type: TokenType;
  otpId?: string;
}

function signToken(userId: string, type: TokenType, secret: string, expiresIn: string, extra = {}) {
  return jwt.sign({ type, ...extra }, secret, {
    subject: userId,
    expiresIn: expiresIn as jwt.SignOptions["expiresIn"],
    jwtid: randomBytes(16).toString("hex"),
  });
}

export function createAccessToken(userId: string) {
  return signToken(userId, "access", env.JWT_ACCESS_SECRET, env.JWT_ACCESS_EXPIRES_IN);
}

export function createRefreshToken(userId: string) {
  return signToken(userId, "refresh", env.JWT_REFRESH_SECRET, env.JWT_REFRESH_EXPIRES_IN);
}

export function createResetToken(userId: string, otpId: string) {
  return signToken(userId, "password_reset", env.JWT_REFRESH_SECRET, "10m", { otpId });
}

export function verifyToken(token: string, type: TokenType): TokenPayload {
  try {
    const secret = type === "access" ? env.JWT_ACCESS_SECRET : env.JWT_REFRESH_SECRET;
    const payload = jwt.verify(token, secret);
    if (typeof payload === "string" || payload.type !== type || typeof payload.sub !== "string") {
      throw new Error("Invalid token payload");
    }
    return payload as TokenPayload;
  } catch {
    throw new AppError(401, "INVALID_TOKEN", "Token đã hết hạn hoặc không hợp lệ.");
  }
}

export function hashToken(value: string) {
  return createHmac("sha256", env.JWT_REFRESH_SECRET).update(value).digest("hex");
}

export function hashOtp(email: string, code: string) {
  return createHmac("sha256", env.JWT_REFRESH_SECRET)
    .update(`${email}:${code}`)
    .digest("hex");
}

export function tokenExpiresAt(token: string) {
  const decoded = jwt.decode(token);
  if (!decoded || typeof decoded === "string" || typeof decoded.exp !== "number") {
    throw new AppError(500, "TOKEN_ERROR", "Không tạo được token.");
  }
  return new Date(decoded.exp * 1000);
}
