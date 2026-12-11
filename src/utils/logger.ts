import pino, { type DestinationStream } from "pino";
import { env } from "../config/env.js";

export const LOGGER_REDACT_PATHS = [
  "req.headers.authorization",
  "headers.authorization",
  "authorization",
  "password",
  "passwordHash",
  "newPassword",
  "otp",
  "code",
  "token",
  "accessToken",
  "refreshToken",
  "resetToken",
  "idToken",
  "apiKey",
  "prompt",
  "content",
  "GEMINI_API_KEY",
  "OPENAI_API_KEY",
  "SMTP_PASS",
  "S3_SECRET_KEY",
  "body.password",
  "body.newPassword",
  "body.code",
  "body.otp",
  "body.idToken",
  "body.refreshToken",
  "body.resetToken",
  "req.body.password",
  "req.body.newPassword",
  "req.body.code",
  "req.body.otp",
  "req.body.idToken",
  "req.body.refreshToken",
  "req.body.resetToken",
  "*.password",
  "*.passwordHash",
  "*.newPassword",
  "*.otp",
  "*.code",
  "*.token",
  "*.accessToken",
  "*.refreshToken",
  "*.resetToken",
  "*.idToken",
  "*.apiKey",
  "*.authorization",
  "*.prompt",
  "*.content",
];

export function sanitizeErrorForLog(err: unknown): { name: string; errorCode?: string } {
  if (err && typeof err === "object") {
    const e = err as { name?: unknown; code?: unknown };
    return {
      name: typeof e.name === "string" ? e.name : "Error",
      ...(typeof e.code === "string" ? { errorCode: e.code } : {}),
    };
  }
  return { name: "UnknownError" };
}

export function createLogger(destination?: DestinationStream, level?: string) {
  return pino(
    {
      level: level ?? (env.NODE_ENV === "test" ? "silent" : "info"),
      redact: {
        paths: LOGGER_REDACT_PATHS,
        censor: "[REDACTED]",
      },
    },
    destination,
  );
}

export const logger = createLogger();
