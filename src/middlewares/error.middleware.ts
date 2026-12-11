import type { NextFunction, Request, Response } from "express";
import { ZodError } from "zod";
import { AppError } from "../utils/errors.js";
import { logger, sanitizeErrorForLog } from "../utils/logger.js";

function isBodyParserError(err: unknown): err is { type?: string; status?: number; statusCode?: number } {
  return Boolean(err && typeof err === "object" && ("type" in err || "status" in err || "statusCode" in err));
}

export function errorMiddleware(
  err: unknown,
  req: Request,
  res: Response,
  _next: NextFunction,
): void {
  const requestId = req.requestId ?? "req_unknown";

  if (err instanceof AppError) {
    res.status(err.statusCode).json({
      error: {
        code: err.code,
        message: err.message,
        requestId,
        details: err.details ?? {},
      },
    });
    return;
  }

  if (err instanceof ZodError) {
    res.status(400).json({
      error: {
        code: "VALIDATION_ERROR",
        message: "Dữ liệu đầu vào không hợp lệ.",
        requestId,
        details: { issues: err.issues },
      },
    });
    return;
  }

  // M9: Map malformed JSON and oversized request bodies to 400/413 with real requestId
  if (isBodyParserError(err)) {
    const status = err.status ?? err.statusCode;
    if (err.type === "entity.too.large" || status === 413) {
      res.status(413).json({
        error: {
          code: "PAYLOAD_TOO_LARGE",
          message: "Kích thước dữ liệu gửi lên vượt quá giới hạn cho phép.",
          requestId,
          details: {},
        },
      });
      return;
    }
    if (err.type === "entity.parse.failed" || (err instanceof SyntaxError && status === 400)) {
      res.status(400).json({
        error: {
          code: "INVALID_JSON",
          message: "Nội dung JSON không hợp lệ.",
          requestId,
          details: {},
        },
      });
      return;
    }
  }

  // M1: Never log raw error object/message/stack or request body which may embed secrets/slide text
  logger.error(
    { error: sanitizeErrorForLog(err), requestId, method: req.method, path: req.path },
    "Unhandled server error",
  );
  res.status(500).json({
    error: {
      code: "INTERNAL_SERVER_ERROR",
      message: "Đã xảy ra lỗi hệ thống. Vui lòng thử lại sau.",
      requestId,
      details: {},
    },
  });
}
