import { Writable } from "node:stream";
import { describe, expect, it } from "vitest";
import { createLogger, LOGGER_REDACT_PATHS, sanitizeErrorForLog } from "../../src/utils/logger.js";

describe("logger redaction policy (M1)", () => {
  it("includes required sensitive paths", () => {
    for (const required of [
      "req.headers.authorization",
      "password",
      "passwordHash",
      "otp",
      "body.code",
      "body.newPassword",
      "body.idToken",
      "accessToken",
      "refreshToken",
      "resetToken",
      "apiKey",
      "prompt",
      "content",
    ]) {
      expect(LOGGER_REDACT_PATHS).toContain(required);
    }
  });

  it("actually redacts sensitive fields and error messages in serialized Pino JSON output", () => {
    const lines: string[] = [];
    const stream = new Writable({
      write(chunk, _enc, cb) {
        lines.push(chunk.toString("utf8"));
        cb();
      },
    });
    const testLogger = createLogger(stream, "info");

    const fakeErr = Object.assign(new Error("Provider failed with SECRET_MARKER_ERR_999 and SLIDE_TEXT_MARKER"), {
      code: "ECONNRESET",
    });

    testLogger.error(
      {
        requestId: "req_test_123",
        body: {
          code: "OTP_MARKER_123456",
          newPassword: "NEW_PASS_MARKER",
          idToken: "GOOGLE_ID_MARKER",
        },
        prompt: "PROMPT_SLIDE_MARKER",
        error: sanitizeErrorForLog(fakeErr),
      },
      "Simulated error",
    );

    const output = lines.join("");
    expect(output).toContain("req_test_123");
    expect(output).toContain("ECONNRESET");
    expect(output).not.toContain("OTP_MARKER_123456");
    expect(output).not.toContain("NEW_PASS_MARKER");
    expect(output).not.toContain("GOOGLE_ID_MARKER");
    expect(output).not.toContain("PROMPT_SLIDE_MARKER");
    expect(output).not.toContain("SECRET_MARKER_ERR_999");
    expect(output).not.toContain("SLIDE_TEXT_MARKER");
  });
});
