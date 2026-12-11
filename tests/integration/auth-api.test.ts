import request from "supertest";
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  register: vi.fn(), login: vi.fn(), googleLogin: vi.fn(), refresh: vi.fn(), logout: vi.fn(),
  requestPasswordReset: vi.fn(), verifyPasswordResetOtp: vi.fn(), resetPassword: vi.fn(),
  userFindUnique: vi.fn(), userFindUniqueOrThrow: vi.fn(), userUpdate: vi.fn(), userUpdateMany: vi.fn(),
}));

vi.mock("../../src/modules/auth/auth.service.js", () => ({
  ...mocks,
  publicUser: (user: Record<string, unknown>) => ({
    id: user.id, email: user.email, fullName: user.fullName, avatarUrl: user.avatarUrl,
    reminderEnabled: user.reminderEnabled, reminderTime: user.reminderTime,
  }),
}));
vi.mock("../../src/config/prisma.js", () => {
  const userClient = {
    findUnique: mocks.userFindUnique,
    findUniqueOrThrow: mocks.userFindUniqueOrThrow,
    update: mocks.userUpdate,
    updateMany: mocks.userUpdateMany,
  };
  return {
    prisma: {
      user: userClient,
      $transaction: (fn: (tx: { user: typeof userClient }) => unknown) => fn({ user: userClient }),
    },
  };
});

import { createApp } from "../../src/app.js";
import { createAccessToken, createRefreshToken } from "../../src/modules/auth/auth.tokens.js";

const userId = "123e4567-e89b-12d3-a456-426614174000";
const user = {
  id: userId, email: "student@example.com", fullName: "Student", avatarUrl: null,
  reminderEnabled: true, reminderTime: "20:00",
};
const app = createApp();

beforeEach(() => {
  vi.clearAllMocks();
  mocks.userFindUnique.mockResolvedValue(user);
  mocks.userFindUniqueOrThrow.mockResolvedValue(user);
  mocks.userUpdate.mockResolvedValue({ ...user, reminderEnabled: false, reminderTime: "08:30" });
  mocks.userUpdateMany.mockResolvedValue({ count: 1 });
});

describe("auth and profile HTTP contract", () => {
  it("normalizes register email and returns a session", async () => {
    mocks.register.mockResolvedValue({ accessToken: "access", refreshToken: "refresh", user });
    const res = await request(app).post("/api/v1/auth/register").send({
      email: " Student@Example.com ", password: "longpassword", fullName: "Student",
    });
    expect(res.status).toBe(201);
    expect(mocks.register).toHaveBeenCalledWith("student@example.com", "longpassword", "Student");
    expect(res.body.user.id).toBe(userId);
  });

  it("rejects invalid bodies with the standard error envelope", async () => {
    const res = await request(app).post("/api/v1/auth/register").send({ email: "bad", password: "x" });
    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe("VALIDATION_ERROR");
    expect(res.body.error.requestId).toMatch(/^req_/);
    expect(mocks.register).not.toHaveBeenCalled();
  });

  it("requires an access token for profile and rejects refresh tokens", async () => {
    expect((await request(app).get("/api/v1/users/me")).status).toBe(401);
    expect((await request(app).get("/api/v1/users/me")
      .set("Authorization", `Bearer ${createRefreshToken(userId)}`)).status).toBe(401);
    const res = await request(app).get("/api/v1/users/me")
      .set("Authorization", `Bearer ${createAccessToken(userId)}`);
    expect(res.status).toBe(200);
    expect(res.body.user.email).toBe(user.email);
    expect(mocks.userFindUnique).toHaveBeenCalledWith({ where: { id: userId } });
  });

  it("validates and updates reminder settings only for token user", async () => {
    const token = createAccessToken(userId);
    const bad = await request(app).patch("/api/v1/users/me")
      .set("Authorization", `Bearer ${token}`).send({ reminderTime: "25:99" });
    expect(bad.status).toBe(400);
    const res = await request(app).patch("/api/v1/users/me")
      .set("Authorization", `Bearer ${token}`)
      .send({ reminderEnabled: false, reminderTime: "08:30" });
    expect(res.status).toBe(200);
    expect(mocks.userUpdate).toHaveBeenCalledWith({
      where: { id: userId },
      data: { reminderEnabled: false, reminderTime: "08:30", reminderOptedOutAt: expect.any(Date) },
    });
  });

  it("returns a generic forgot-password response", async () => {
    mocks.requestPasswordReset.mockResolvedValue(undefined);
    const res = await request(app).post("/api/v1/auth/forgot-password")
      .send({ email: "Student@Example.com" });
    expect(res.status).toBe(202);
    expect(res.body.message).not.toContain("student@example.com");
    expect(mocks.requestPasswordReset).toHaveBeenCalledWith("student@example.com");
  });
});
