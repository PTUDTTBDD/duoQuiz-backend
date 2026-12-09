import { beforeEach, describe, expect, it, vi } from "vitest";
import argon2 from "argon2";

const db = vi.hoisted(() => ({
  userFindUnique: vi.fn(), userCreate: vi.fn(), userUpdate: vi.fn(),
  googleVerifyIdToken: vi.fn(),
  refreshUpdateMany: vi.fn(), refreshCreate: vi.fn(),
  otpFindFirst: vi.fn(), otpUpdateMany: vi.fn(), otpDeleteMany: vi.fn(),
  transaction: vi.fn(),
}));

vi.mock("google-auth-library", () => ({
  OAuth2Client: class {
    verifyIdToken = db.googleVerifyIdToken;
  },
}));

vi.mock("../../src/config/prisma.js", () => {
  const tx = {
    user: { findUnique: db.userFindUnique, update: db.userUpdate },
    refreshToken: { updateMany: db.refreshUpdateMany, create: db.refreshCreate },
    otpCode: { deleteMany: db.otpDeleteMany },
  };
  return { prisma: {
    user: { findUnique: db.userFindUnique, create: db.userCreate },
    refreshToken: { updateMany: db.refreshUpdateMany, create: db.refreshCreate },
    otpCode: { findFirst: db.otpFindFirst, updateMany: db.otpUpdateMany },
    $transaction: (fn: (client: typeof tx) => unknown) => fn(tx),
  } };
});

import {
  googleLogin, login, refresh, register, resetPassword, verifyPasswordResetOtp,
} from "../../src/modules/auth/auth.service.js";
import { env } from "../../src/config/env.js";
import {
  createRefreshToken, createResetToken, hashOtp,
} from "../../src/modules/auth/auth.tokens.js";

const userId = "123e4567-e89b-12d3-a456-426614174000";
const user = {
  id: userId, email: "student@example.com", fullName: null, avatarUrl: null,
  reminderEnabled: true, reminderTime: "20:00",
};

beforeEach(() => {
  vi.clearAllMocks();
  db.userFindUnique.mockResolvedValue(user);
  db.userCreate.mockResolvedValue(user);
  db.refreshCreate.mockResolvedValue({});
  db.userUpdate.mockResolvedValue(user);
  db.otpUpdateMany.mockResolvedValue({ count: 1 });
  db.otpDeleteMany.mockResolvedValue({ count: 1 });
  db.refreshUpdateMany.mockResolvedValue({ count: 1 });
});

describe("email and password account", () => {
  it("hashes a registered password and saves only a hash of the refresh token", async () => {
    db.userFindUnique.mockResolvedValueOnce(null);
    const result = await register(user.email, "long-password", "Student");
    expect(result.user.email).toBe(user.email);
    const created = db.userCreate.mock.calls[0][0];
    expect(created.data.passwordHash).not.toBe("long-password");
    expect(created.data.passwordHash).toMatch(/^\$argon2id\$/);
    const saved = db.refreshCreate.mock.calls[0][0];
    expect(saved.data.tokenHash).not.toBe(result.refreshToken);
  });

  it("rejects the same generic credential error for unknown account and wrong password", async () => {
    db.userFindUnique.mockResolvedValueOnce(null);
    await expect(login("unknown@example.com", "wrong"))
      .rejects.toMatchObject({ code: "INVALID_CREDENTIALS" });
    db.userFindUnique.mockResolvedValueOnce({ ...user, passwordHash: await argon2.hash("correct-password") });
    await expect(login(user.email, "wrong"))
      .rejects.toMatchObject({ code: "INVALID_CREDENTIALS" });
  });
});

describe("Google sign-in", () => {
  it("verifies an ID token audience and creates a user only for verified email", async () => {
    const original = env.GOOGLE_CLIENT_ID;
    env.GOOGLE_CLIENT_ID = "test-web-client-id";
    try {
      db.googleVerifyIdToken.mockResolvedValue({
        getPayload: () => ({ sub: "google-sub-1", email: user.email, email_verified: true, name: "Student" }),
      });
      db.userFindUnique.mockResolvedValueOnce(null).mockResolvedValueOnce(null);
      const result = await googleLogin("fake-google-id-token");
      expect(result.user.id).toBe(userId);
      expect(db.googleVerifyIdToken).toHaveBeenCalledWith({
        idToken: "fake-google-id-token", audience: "test-web-client-id",
      });
      expect(db.userCreate).toHaveBeenCalledWith(expect.objectContaining({
        data: expect.objectContaining({ googleSub: "google-sub-1", email: user.email }),
      }));
    } finally {
      env.GOOGLE_CLIENT_ID = original;
    }
  });

  it("rejects a Google identity without a verified email", async () => {
    const original = env.GOOGLE_CLIENT_ID;
    env.GOOGLE_CLIENT_ID = "test-web-client-id";
    try {
      db.googleVerifyIdToken.mockResolvedValue({
        getPayload: () => ({ sub: "google-sub-2", email: user.email, email_verified: false }),
      });
      await expect(googleLogin("unverified-id-token"))
        .rejects.toMatchObject({ code: "INVALID_GOOGLE_TOKEN" });
      expect(db.userCreate).not.toHaveBeenCalled();
    } finally {
      env.GOOGLE_CLIENT_ID = original;
    }
  });

  it("rejects auto-linking Google onto an existing Email/Password account (H1)", async () => {
    const original = env.GOOGLE_CLIENT_ID;
    env.GOOGLE_CLIENT_ID = "test-web-client-id";
    try {
      db.googleVerifyIdToken.mockResolvedValue({
        getPayload: () => ({ sub: "google-sub-victim", email: user.email, email_verified: true }),
      });
      db.userFindUnique
        .mockResolvedValueOnce(null)
        .mockResolvedValueOnce({ ...user, googleSub: null, passwordHash: "$argon2id$attacker" });
      await expect(googleLogin("victim-google-id-token"))
        .rejects.toMatchObject({ statusCode: 409, code: "EMAIL_PASSWORD_ACCOUNT_EXISTS" });
      expect(db.userCreate).not.toHaveBeenCalled();
    } finally {
      env.GOOGLE_CLIENT_ID = original;
    }
  });

  it("rejects an invalid Google ID token", async () => {
    const original = env.GOOGLE_CLIENT_ID;
    env.GOOGLE_CLIENT_ID = "test-web-client-id";
    try {
      db.googleVerifyIdToken.mockRejectedValue(new Error("invalid signature"));
      await expect(googleLogin("invalid-id-token"))
        .rejects.toMatchObject({ code: "INVALID_GOOGLE_TOKEN" });
      expect(db.userCreate).not.toHaveBeenCalled();
    } finally {
      env.GOOGLE_CLIENT_ID = original;
    }
  });
});

describe("refresh token rotation", () => {
  it("replaces an active token and rejects replay of a revoked one", async () => {
    const oldToken = createRefreshToken(userId);
    const result = await refresh(oldToken);
    expect(result.refreshToken).not.toBe(oldToken);
    expect(result.user.id).toBe(userId);
    expect(db.refreshCreate).toHaveBeenCalledTimes(1);
    db.refreshUpdateMany.mockResolvedValueOnce({ count: 0 });
    await expect(refresh(oldToken)).rejects.toMatchObject({ code: "INVALID_REFRESH_TOKEN" });
  });
});

describe("password reset OTP", () => {
  it("counts invalid attempts and does not return a reset token", async () => {
    db.otpFindFirst.mockResolvedValue({
      id: "otp-1", userId, email: user.email, codeHash: hashOtp(user.email, "123456"),
      attempts: 1, usedAt: null, expiresAt: new Date(Date.now() + 60_000),
    });
    await expect(verifyPasswordResetOtp(user.email, "000000"))
      .rejects.toMatchObject({ code: "INVALID_OTP" });
    expect(db.otpUpdateMany).toHaveBeenCalledWith(expect.objectContaining({
      data: { attempts: { increment: 1 } },
    }));
  });

  it.each([
    ["expired", new Date(Date.now() - 1_000), 0],
    ["maximum attempts reached", new Date(Date.now() + 60_000), 5],
  ])("rejects an OTP when %s", async (_case, expiresAt, attempts) => {
    db.otpFindFirst.mockResolvedValue({
      id: "otp-1", userId, email: user.email, codeHash: hashOtp(user.email, "123456"),
      attempts, usedAt: null, expiresAt,
    });
    await expect(verifyPasswordResetOtp(user.email, "123456"))
      .rejects.toMatchObject({ code: "INVALID_OTP" });
    expect(db.otpUpdateMany).not.toHaveBeenCalled();
  });

  it("marks a valid OTP used and issues a short-lived reset token", async () => {
    db.otpFindFirst.mockResolvedValue({
      id: "otp-1", userId, email: user.email, codeHash: hashOtp(user.email, "123456"),
      attempts: 0, usedAt: null, expiresAt: new Date(Date.now() + 60_000),
    });
    const result = await verifyPasswordResetOtp(user.email, "123456");
    expect(result.resetToken).toBeTruthy();
    expect(db.otpUpdateMany).toHaveBeenCalledWith(expect.objectContaining({
      data: { usedAt: expect.any(Date) },
    }));
  });

  it("consumes the reset token once and revokes existing sessions", async () => {
    const token = createResetToken(userId, "otp-1");
    await resetPassword(token, "new-long-password");
    expect(db.userUpdate).toHaveBeenCalledWith(expect.objectContaining({
      data: { passwordHash: expect.any(String) },
    }));
    expect(db.refreshUpdateMany).toHaveBeenCalledWith(expect.objectContaining({
      where: { userId, revokedAt: null },
    }));
    db.otpDeleteMany.mockResolvedValueOnce({ count: 0 });
    await expect(resetPassword(token, "new-long-password"))
      .rejects.toMatchObject({ code: "INVALID_TOKEN" });
  });
});
