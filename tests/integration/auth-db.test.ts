import { randomUUID } from "node:crypto";
import request from "supertest";
import { afterAll, describe, expect, it } from "vitest";
import { createApp } from "../../src/app.js";
import { prisma } from "../../src/config/prisma.js";

const run = process.env.RUN_BACKEND_DB_TEST === "1";
const app = createApp();

afterAll(async () => {
  if (run) await prisma.$disconnect();
});

describe.skipIf(!run)("auth with real PostgreSQL", () => {
  it("registers, reads profile, rotates tokens, logs out and enforces user ownership", async () => {
    const emailA = `auth-test-${randomUUID()}@example.com`;
    const emailB = `auth-test-${randomUUID()}@example.com`;
    const password = "A-long-test-password-123";
    try {
      const a = await request(app).post("/api/v1/auth/register")
        .send({ email: emailA, password, fullName: "Student A" });
      const b = await request(app).post("/api/v1/auth/register")
        .send({ email: emailB, password, fullName: "Student B" });
      expect(a.status).toBe(201);
      expect(b.status).toBe(201);
      expect(a.body.user.id).not.toBe(b.body.user.id);
      const stored = await prisma.user.findUniqueOrThrow({ where: { email: emailA } });
      expect(stored.passwordHash).toMatch(/^\$argon2id\$/);
      expect(stored.passwordHash).not.toBe(password);

      const profile = await request(app).get("/api/v1/users/me")
        .set("Authorization", `Bearer ${a.body.accessToken}`);
      expect(profile.status).toBe(200);
      expect(profile.body.user.email).toBe(emailA);
      expect(profile.body.user).not.toHaveProperty("passwordHash");
      const updated = await request(app).patch("/api/v1/users/me")
        .set("Authorization", `Bearer ${a.body.accessToken}`)
        .send({ reminderEnabled: false, reminderTime: "08:30" });
      expect(updated.status).toBe(200);
      expect(updated.body.user.reminderTime).toBe("08:30");
      const bProfile = await request(app).get("/api/v1/users/me")
        .set("Authorization", `Bearer ${b.body.accessToken}`);
      expect(bProfile.body.user.reminderTime).toBe("20:00");

      const rotated = await request(app).post("/api/v1/auth/refresh")
        .send({ refreshToken: a.body.refreshToken });
      expect(rotated.status).toBe(200);
      expect(rotated.body.refreshToken).not.toBe(a.body.refreshToken);
      expect((await request(app).post("/api/v1/auth/refresh")
        .send({ refreshToken: a.body.refreshToken })).status).toBe(401);
      expect((await request(app).post("/api/v1/auth/logout")
        .send({ refreshToken: rotated.body.refreshToken })).status).toBe(204);
      expect((await request(app).post("/api/v1/auth/refresh")
        .send({ refreshToken: rotated.body.refreshToken })).status).toBe(401);

      const login = await request(app).post("/api/v1/auth/login")
        .send({ email: emailA, password });
      expect(login.status).toBe(200);
      expect(login.body.user.reminderEnabled).toBe(false);
    } finally {
      await prisma.user.deleteMany({ where: { email: { in: [emailA, emailB] } } });
    }
  });
});
