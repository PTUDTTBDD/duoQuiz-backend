import { describe, expect, it } from "vitest";
import {
  createAccessToken,
  createRefreshToken,
  createResetToken,
  hashOtp,
  hashToken,
  tokenExpiresAt,
  verifyToken,
} from "../../src/modules/auth/auth.tokens.js";

const userId = "123e4567-e89b-12d3-a456-426614174000";

describe("auth tokens", () => {
  it("keeps access, refresh and password-reset tokens in separate types", () => {
    const access = createAccessToken(userId);
    const refresh = createRefreshToken(userId);
    const reset = createResetToken(userId, "otp-id");
    expect(verifyToken(access, "access").sub).toBe(userId);
    expect(verifyToken(refresh, "refresh").sub).toBe(userId);
    expect(verifyToken(reset, "password_reset").otpId).toBe("otp-id");
    expect(() => verifyToken(refresh, "access")).toThrow();
    expect(() => verifyToken(reset, "refresh")).toThrow();
    expect(tokenExpiresAt(refresh).getTime()).toBeGreaterThan(Date.now());
  });

  it("hashes OTP and refresh token without storing their plaintext", () => {
    expect(hashOtp("student@example.com", "123456")).not.toContain("123456");
    expect(hashOtp("student@example.com", "123456")).not.toBe(hashOtp("other@example.com", "123456"));
    expect(hashToken("secret-refresh")).not.toBe("secret-refresh");
  });
});
