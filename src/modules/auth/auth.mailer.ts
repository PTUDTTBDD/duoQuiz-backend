import nodemailer from "nodemailer";
import { env } from "../../config/env.js";
import { AppError } from "../../utils/errors.js";

export function requireMailConfig() {
  if (!env.SMTP_HOST || !env.SMTP_USER || !env.SMTP_PASS || !env.EMAIL_FROM) {
    throw new AppError(503, "EMAIL_NOT_CONFIGURED", "Dịch vụ gửi email chưa được cấu hình.");
  }
}

export async function sendPasswordResetCode(email: string, code: string) {
  requireMailConfig();
  const transport = nodemailer.createTransport({
    host: env.SMTP_HOST,
    port: env.SMTP_PORT,
    secure: env.SMTP_PORT === 465,
    auth: { user: env.SMTP_USER, pass: env.SMTP_PASS },
  });
  await transport.sendMail({
    from: env.EMAIL_FROM,
    to: email,
    subject: "Mã đặt lại mật khẩu DuoQuiz",
    text: `Mã đặt lại mật khẩu của bạn là ${code}. Mã có hiệu lực trong 10 phút.`,
  });
}
