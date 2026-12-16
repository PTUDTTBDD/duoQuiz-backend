import { randomInt, timingSafeEqual } from "node:crypto";
import argon2 from "argon2";
import { OAuth2Client } from "google-auth-library";
import { Prisma, type User } from "@prisma/client";
import { env } from "../../config/env.js";
import { prisma } from "../../config/prisma.js";
import { AppError } from "../../utils/errors.js";
import { requireMailConfig, sendPasswordResetCode } from "./auth.mailer.js";
import {
  createAccessToken,
  createRefreshToken,
  createResetToken,
  hashOtp,
  hashToken,
  tokenExpiresAt,
  verifyToken,
} from "./auth.tokens.js";

const OTP_TTL_MS = 10 * 60 * 1000;
const OTP_MAX_ATTEMPTS = 5;
const OTP_MIN_RESEND_MS = 60 * 1000;
const OTP_MAX_REQUESTS_PER_HOUR = 5;

export function publicUser(user: User) {
  return {
    id: user.id,
    email: user.email,
    fullName: user.fullName,
    avatarUrl: user.avatarUrl,
    reminderEnabled: user.reminderEnabled,
    reminderTime: user.reminderTime,
  };
}

async function issueSession(user: User) {
  const accessToken = createAccessToken(user.id);
  const refreshToken = createRefreshToken(user.id);
  await prisma.refreshToken.create({
    data: {
      userId: user.id,
      tokenHash: hashToken(refreshToken),
      expiresAt: tokenExpiresAt(refreshToken),
    },
  });
  return { accessToken, refreshToken, user: publicUser(user) };
}

export async function register(email: string, password: string, fullName?: string) {
  const existing = await prisma.user.findUnique({ where: { email } });
  if (existing) throw new AppError(409, "EMAIL_ALREADY_EXISTS", "Email đã được sử dụng.");
  const passwordHash = await argon2.hash(password, { type: argon2.argon2id });
  try {
    const user = await prisma.user.create({ data: { email, passwordHash, fullName } });
    return issueSession(user);
  } catch (error) {
    if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002") {
      throw new AppError(409, "EMAIL_ALREADY_EXISTS", "Email đã được sử dụng.");
    }
    throw error;
  }
}

export async function login(email: string, password: string) {
  const user = await prisma.user.findUnique({ where: { email } });
  const valid = user?.passwordHash ? await argon2.verify(user.passwordHash, password) : false;
  if (!user || !valid) {
    throw new AppError(401, "INVALID_CREDENTIALS", "Email hoặc mật khẩu không đúng.");
  }
  return issueSession(user);
}

export async function googleLogin(idToken: string) {
  if (!env.GOOGLE_CLIENT_ID) {
    throw new AppError(503, "GOOGLE_NOT_CONFIGURED", "Đăng nhập Google chưa được cấu hình.");
  }
  const client = new OAuth2Client(env.GOOGLE_CLIENT_ID);
  let payload;
  try {
    const ticket = await client.verifyIdToken({ idToken, audience: env.GOOGLE_CLIENT_ID });
    payload = ticket.getPayload();
  } catch {
    throw new AppError(401, "INVALID_GOOGLE_TOKEN", "Google ID Token không hợp lệ.");
  }
  if (!payload?.sub || !payload.email || !payload.email_verified) {
    throw new AppError(401, "INVALID_GOOGLE_TOKEN", "Tài khoản Google chưa xác minh email.");
  }
  const email = payload.email.trim().toLowerCase();
  let user = await prisma.user.findUnique({ where: { googleSub: payload.sub } });
  if (!user) {
    const existingByEmail = await prisma.user.findUnique({ where: { email } });
    if (existingByEmail) {
      if (existingByEmail.googleSub && existingByEmail.googleSub !== payload.sub) {
        throw new AppError(409, "GOOGLE_ACCOUNT_CONFLICT", "Email đã liên kết với tài khoản Google khác.");
      }
      // H1: Never auto-link a Google identity onto an unverified Email/Password account
      // while keeping its passwordHash (prevents pre-registration account takeover).
      if (existingByEmail.passwordHash) {
        throw new AppError(
          409,
          "EMAIL_PASSWORD_ACCOUNT_EXISTS",
          "Email này đã đăng ký bằng mật khẩu. Vui lòng đăng nhập bằng Email và mật khẩu.",
        );
      }
      const linked = await prisma.user.updateMany({
        where: { id: existingByEmail.id, googleSub: null, passwordHash: null },
        data: { googleSub: payload.sub, avatarUrl: existingByEmail.avatarUrl ?? payload.picture ?? null },
      });
      if (linked.count !== 1) {
        throw new AppError(409, "GOOGLE_ACCOUNT_CONFLICT", "Không thể liên kết tài khoản Google. Vui lòng thử lại.");
      }
      user = await prisma.user.findUniqueOrThrow({ where: { id: existingByEmail.id } });
    } else {
      try {
        user = await prisma.user.create({
          data: {
            email,
            googleSub: payload.sub,
            fullName: payload.name ?? null,
            avatarUrl: payload.picture ?? null,
          },
        });
      } catch (error) {
        if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002") {
          const raced = await prisma.user.findUnique({ where: { googleSub: payload.sub } });
          if (raced) {
            user = raced;
          } else {
            throw new AppError(409, "GOOGLE_ACCOUNT_CONFLICT", "Tài khoản đã tồn tại. Vui lòng thử lại.");
          }
        } else {
          throw error;
        }
      }
    }
  }
  return issueSession(user);
}

export async function refresh(refreshToken: string) {
  const payload = verifyToken(refreshToken, "refresh");
  const oldHash = hashToken(refreshToken);
  const now = new Date();
  const replacement = createRefreshToken(payload.sub);
  const user = await prisma.$transaction(async (tx) => {
    const revoked = await tx.refreshToken.updateMany({
      where: { userId: payload.sub, tokenHash: oldHash, revokedAt: null, expiresAt: { gt: now } },
      data: { revokedAt: now },
    });
    if (revoked.count !== 1) {
      throw new AppError(401, "INVALID_REFRESH_TOKEN", "Refresh token đã hết hạn hoặc bị thu hồi.");
    }
    const currentUser = await tx.user.findUnique({ where: { id: payload.sub } });
    if (!currentUser) throw new AppError(401, "INVALID_REFRESH_TOKEN", "Tài khoản không tồn tại.");
    await tx.refreshToken.create({
      data: { userId: currentUser.id, tokenHash: hashToken(replacement), expiresAt: tokenExpiresAt(replacement) },
    });
    return currentUser;
  });
  return { accessToken: createAccessToken(user.id), refreshToken: replacement, user: publicUser(user) };
}

export async function logout(refreshToken: string) {
  const payload = verifyToken(refreshToken, "refresh");
  const updated = await prisma.refreshToken.updateMany({
    where: { userId: payload.sub, tokenHash: hashToken(refreshToken), revokedAt: null },
    data: { revokedAt: new Date() },
  });
  if (updated.count !== 1) {
    throw new AppError(401, "INVALID_REFRESH_TOKEN", "Refresh token đã bị thu hồi.");
  }
}

export async function requestPasswordReset(email: string) {
  requireMailConfig();
  const user = await prisma.user.findUnique({ where: { email } });
  // Keep the same public response for known and unknown addresses.
  if (!user) return;

  const code = randomInt(0, 1_000_000).toString().padStart(6, "0");

  // M4: Serialize OTP rate-limit checks and issuance per user using row-level lock
  const otp = await prisma.$transaction(async (tx) => {
    if (typeof tx.$queryRaw === "function") {
      await tx.$queryRaw`SELECT id FROM users WHERE id = ${user.id}::uuid FOR UPDATE`;
    }
    const now = new Date();
    const recent = await tx.otpCode.findFirst({
      where: { email, purpose: "PASSWORD_RESET" },
      orderBy: { createdAt: "desc" },
    });
    if (recent && now.getTime() - recent.createdAt.getTime() < OTP_MIN_RESEND_MS) return null;
    const hourlyCount = await tx.otpCode.count({
      where: { email, purpose: "PASSWORD_RESET", createdAt: { gte: new Date(now.getTime() - 60 * 60 * 1000) } },
    });
    if (hourlyCount >= OTP_MAX_REQUESTS_PER_HOUR) return null;

    await tx.otpCode.updateMany({
      where: { email, purpose: "PASSWORD_RESET", usedAt: null },
      data: { usedAt: now },
    });
    return tx.otpCode.create({
      data: {
        userId: user.id,
        email,
        purpose: "PASSWORD_RESET",
        codeHash: hashOtp(email, code),
        expiresAt: new Date(now.getTime() + OTP_TTL_MS),
      },
    });
  });

  if (!otp) return;

  try {
    await sendPasswordResetCode(email, code, {
      recipientName: user.fullName,
      expiresInMinutes: Math.round(OTP_TTL_MS / 60_000),
    });
  } catch {
    await prisma.otpCode.delete({ where: { id: otp.id } }).catch(() => undefined);
    throw new AppError(503, "EMAIL_DELIVERY_FAILED", "Không gửi được email. Vui lòng thử lại sau.");
  }
}

export async function verifyPasswordResetOtp(email: string, code: string) {
  const otp = await prisma.otpCode.findFirst({
    where: { email, purpose: "PASSWORD_RESET", usedAt: null },
    orderBy: { createdAt: "desc" },
  });
  if (!otp || !otp.userId || otp.expiresAt <= new Date() || otp.attempts >= OTP_MAX_ATTEMPTS) {
    throw new AppError(400, "INVALID_OTP", "Mã OTP không hợp lệ hoặc đã hết hạn.");
  }
  const expected = Buffer.from(otp.codeHash, "hex");
  const actual = Buffer.from(hashOtp(email, code), "hex");
  const valid = expected.length === actual.length && timingSafeEqual(expected, actual);
  const now = new Date();
  const updated = await prisma.otpCode.updateMany({
    where: { id: otp.id, usedAt: null, attempts: { lt: OTP_MAX_ATTEMPTS }, expiresAt: { gt: now } },
    data: valid ? { usedAt: now } : { attempts: { increment: 1 } },
  });
  if (updated.count !== 1 || !valid) {
    throw new AppError(400, "INVALID_OTP", "Mã OTP không hợp lệ hoặc đã hết hạn.");
  }
  return { resetToken: createResetToken(otp.userId, otp.id) };
}

export async function resetPassword(resetToken: string, newPassword: string) {
  const payload = verifyToken(resetToken, "password_reset");
  if (!payload.otpId) throw new AppError(401, "INVALID_TOKEN", "Reset token không hợp lệ.");
  const passwordHash = await argon2.hash(newPassword, { type: argon2.argon2id });
  const now = new Date();
  await prisma.$transaction(async (tx) => {
    if (typeof tx.$queryRaw === "function") {
      await tx.$queryRaw`SELECT id FROM users WHERE id = ${payload.sub}::uuid FOR UPDATE`;
    }
    const consumed = await tx.otpCode.deleteMany({
      where: { id: payload.otpId, userId: payload.sub, usedAt: { not: null }, expiresAt: { gt: now } },
    });
    if (consumed.count !== 1) throw new AppError(401, "INVALID_TOKEN", "Reset token đã sử dụng hoặc hết hạn.");
    // M5: Invalidate ALL remaining password reset OTPs/grants for this user
    await tx.otpCode.deleteMany({
      where: { userId: payload.sub, purpose: "PASSWORD_RESET" },
    });
    await tx.user.update({ where: { id: payload.sub }, data: { passwordHash } });
    await tx.refreshToken.updateMany({
      where: { userId: payload.sub, revokedAt: null },
      data: { revokedAt: now },
    });
  });
}
