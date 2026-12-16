import { existsSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import nodemailer from "nodemailer";
import { env } from "../../config/env.js";
import { AppError } from "../../utils/errors.js";
import {
  buildPasswordResetEmailTemplate,
  DUOQUIZ_LOGO_CID,
} from "./auth.email-template.js";

const CURRENT_DIR = path.dirname(fileURLToPath(import.meta.url));

export function resolveDuoQuizLogoPath(): string | null {
  const candidates = [
    path.resolve(CURRENT_DIR, "../../../assets/logo-duoquiz.jpg"),
    path.resolve(process.cwd(), "assets/logo-duoquiz.jpg"),
  ];
  for (const candidate of candidates) {
    if (existsSync(candidate)) {
      return candidate;
    }
  }
  return null;
}

export function requireMailConfig() {
  if (!env.SMTP_HOST || !env.SMTP_USER || !env.SMTP_PASS || !env.EMAIL_FROM) {
    throw new AppError(503, "EMAIL_NOT_CONFIGURED", "Dịch vụ gửi email chưa được cấu hình.");
  }
}

export interface SendPasswordResetCodeOptions {
  recipientName?: string | null;
  expiresInMinutes?: number;
}

export async function sendPasswordResetCode(
  email: string,
  code: string,
  options: SendPasswordResetCodeOptions = {}
) {
  requireMailConfig();

  const logoPath = resolveDuoQuizLogoPath();
  const rendered = buildPasswordResetEmailTemplate({
    email,
    code,
    recipientName: options.recipientName,
    expiresInMinutes: options.expiresInMinutes ?? 10,
    hasInlineLogo: Boolean(logoPath),
  });

  const transport = nodemailer.createTransport({
    host: env.SMTP_HOST,
    port: env.SMTP_PORT,
    secure: env.SMTP_PORT === 465,
    auth: { user: env.SMTP_USER, pass: env.SMTP_PASS },
  });

  await transport.sendMail({
    from: env.EMAIL_FROM,
    to: email,
    subject: rendered.subject,
    text: rendered.text,
    html: rendered.html,
    ...(logoPath
      ? {
          attachments: [
            {
              filename: "logo-duoquiz.jpg",
              path: logoPath,
              cid: DUOQUIZ_LOGO_CID,
              contentDisposition: "inline",
            },
          ],
        }
      : {}),
  });
}
