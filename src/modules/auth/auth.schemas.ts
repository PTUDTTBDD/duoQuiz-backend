import { z } from "zod";

const email = z.string().trim().email().max(254).transform((value) => value.toLowerCase());
const password = z.string().min(8).max(128);

export const registerSchema = z.object({
  email,
  password,
  fullName: z.string().trim().min(1).max(100).optional(),
}).strict();

export const loginSchema = z.object({ email, password: z.string().min(1) }).strict();
export const googleSchema = z.object({ idToken: z.string().min(1) }).strict();
export const refreshSchema = z.object({ refreshToken: z.string().min(1) }).strict();
export const forgotPasswordSchema = z.object({ email }).strict();
export const verifyOtpSchema = z.object({ email, code: z.string().regex(/^\d{6}$/) }).strict();
export const resetPasswordSchema = z.object({
  resetToken: z.string().min(1),
  newPassword: password,
}).strict();
