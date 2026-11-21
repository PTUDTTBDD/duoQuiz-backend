import { randomUUID } from "node:crypto";
import request from "supertest";
import { afterAll, describe, expect, it, vi } from "vitest";

const mail = vi.hoisted(() => ({ code: "" }));
vi.mock("../../src/modules/auth/auth.mailer.js", () => ({
  requireMailConfig: () => undefined,
  sendPasswordResetCode: async (_email: string, code: string) => { mail.code = code; },
}));

import { createApp } from "../../src/app.js";
import { prisma } from "../../src/config/prisma.js";

const run = process.env.RUN_BACKEND_DB_TEST === "1";
const app = createApp();

afterAll(async () => {
  if (run) await prisma.$disconnect();
});

describe.skipIf(!run)("password reset with real PostgreSQL and fake mailer", () => {
  it("sends a hashed OTP, rejects wrong code, resets once and revokes previous refresh tokens", async () => {
    const email = `otp-test-${randomUUID()}@example.com`;
    const oldPassword = "Old-long-password-123";
    const newPassword = "New-long-password-456";
    try {
      const registered = await request(app).post("/api/v1/auth/register")
        .send({ email, password: oldPassword });
      expect(registered.status).toBe(201);
      const forgot = await request(app).post("/api/v1/auth/forgot-password").send({ email });
      expect(forgot.status).toBe(202);
      expect(mail.code).toMatch(/^\d{6}$/);
      const otp = await prisma.otpCode.findFirstOrThrow({ where: { email } });
      expect(otp.codeHash).not.toBe(mail.code);
      expect(otp.expiresAt.getTime()).toBeGreaterThan(Date.now());
      const wrong = mail.code === "000000" ? "111111" : "000000";
      expect((await request(app).post("/api/v1/auth/verify-otp")
        .send({ email, code: wrong })).status).toBe(400);
      const verified = await request(app).post("/api/v1/auth/verify-otp")
        .send({ email, code: mail.code });
      expect(verified.status).toBe(200);
      expect(verified.body.resetToken).toBeTruthy();
      expect((await request(app).post("/api/v1/auth/verify-otp")
        .send({ email, code: mail.code })).status).toBe(400);
      expect((await request(app).post("/api/v1/auth/reset-password")
        .send({ resetToken: verified.body.resetToken, newPassword })).status).toBe(204);
      expect((await request(app).post("/api/v1/auth/reset-password")
        .send({ resetToken: verified.body.resetToken, newPassword })).status).toBe(401);
      expect((await request(app).post("/api/v1/auth/refresh")
        .send({ refreshToken: registered.body.refreshToken })).status).toBe(401);
      expect((await request(app).post("/api/v1/auth/login")
        .send({ email, password: oldPassword })).status).toBe(401);
      expect((await request(app).post("/api/v1/auth/login")
        .send({ email, password: newPassword })).status).toBe(200);
    } finally {
      await prisma.user.deleteMany({ where: { email } });
    }
  });
});
