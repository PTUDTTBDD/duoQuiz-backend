import { Router } from "express";
import rateLimit from "express-rate-limit";
import { validateBody } from "../../middlewares/validate.middleware.js";
import { asyncHandler } from "../../utils/async-handler.js";
import {
  forgotPasswordSchema,
  googleSchema,
  loginSchema,
  refreshSchema,
  registerSchema,
  resetPasswordSchema,
  verifyOtpSchema,
} from "./auth.schemas.js";
import {
  googleLogin,
  login,
  logout,
  refresh,
  register,
  requestPasswordReset,
  resetPassword,
  verifyPasswordResetOtp,
} from "./auth.service.js";

export const authRouter = Router();

const generalLimit = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: 30,
  standardHeaders: "draft-7",
  legacyHeaders: false,
  handler: (req, res) => res.status(429).json({ error: {
    code: "RATE_LIMITED", message: "Thao tác quá nhiều lần. Vui lòng thử lại sau.",
    requestId: req.requestId, details: {},
  } }),
});
const otpLimit = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: 10,
  standardHeaders: "draft-7",
  legacyHeaders: false,
  handler: (req, res) => res.status(429).json({ error: {
    code: "RATE_LIMITED", message: "Thao tác quá nhiều lần. Vui lòng thử lại sau.",
    requestId: req.requestId, details: {},
  } }),
});

authRouter.use(generalLimit);

authRouter.post("/register", validateBody(registerSchema), asyncHandler(async (req, res) => {
  const { email, password, fullName } = req.body;
  res.status(201).json(await register(email, password, fullName));
}));

authRouter.post("/login", validateBody(loginSchema), asyncHandler(async (req, res) => {
  const { email, password } = req.body;
  res.json(await login(email, password));
}));

authRouter.post("/google", validateBody(googleSchema), asyncHandler(async (req, res) => {
  res.json(await googleLogin(req.body.idToken));
}));

authRouter.post("/refresh", validateBody(refreshSchema), asyncHandler(async (req, res) => {
  res.json(await refresh(req.body.refreshToken));
}));

authRouter.post("/logout", validateBody(refreshSchema), asyncHandler(async (req, res) => {
  await logout(req.body.refreshToken);
  res.status(204).send();
}));

authRouter.post("/forgot-password", otpLimit, validateBody(forgotPasswordSchema), asyncHandler(async (req, res) => {
  await requestPasswordReset(req.body.email);
  res.status(202).json({ message: "Nếu email tồn tại, mã đặt lại mật khẩu sẽ được gửi." });
}));

authRouter.post("/verify-otp", otpLimit, validateBody(verifyOtpSchema), asyncHandler(async (req, res) => {
  res.json(await verifyPasswordResetOtp(req.body.email, req.body.code));
}));

authRouter.post("/reset-password", otpLimit, validateBody(resetPasswordSchema), asyncHandler(async (req, res) => {
  await resetPassword(req.body.resetToken, req.body.newPassword);
  res.status(204).send();
}));
