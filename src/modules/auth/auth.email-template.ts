export const DUOQUIZ_LOGO_CID = "duoquiz-logo";

export interface PasswordResetEmailParams {
  email: string;
  code: string;
  recipientName?: string | null;
  expiresInMinutes?: number;
  hasInlineLogo?: boolean;
}

export interface RenderedEmailTemplate {
  subject: string;
  text: string;
  html: string;
}

function escapeHtml(raw: string): string {
  return raw
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

/**
 * Tránh việc Gmail tự động biến địa chỉ email thành liên kết màu xanh gạch chân.
 */
function preventAutoLinkEmail(escapedEmail: string): string {
  return escapedEmail.replace("@", "&#8203;@").replace(/\./g, "&#8203;.");
}

/**
 * Mẫu email OTP đặt lại mật khẩu phong cách tối giản, sạch và chuyên nghiệp (tương thích Gmail Mobile & Web).
 * Dùng ảnh logo nội tuyến qua CID (`cid:duoquiz-logo`) để hiển thị ổn định trên Gmail.
 */
export function buildPasswordResetEmailTemplate(
  params: PasswordResetEmailParams
): RenderedEmailTemplate {
  const {
    email,
    code,
    recipientName,
    expiresInMinutes = 10,
    hasInlineLogo = true,
  } = params;

  const cleanCode = code.trim();
  const cleanName = recipientName?.trim();
  const greetingName = cleanName && cleanName.length > 0 ? cleanName : "bạn";
  const safeGreetingName = escapeHtml(greetingName);
  const safeEmail = preventAutoLinkEmail(escapeHtml(email.trim()));
  const safeCode = escapeHtml(cleanCode);
  const currentYear = new Date().getFullYear();

  const subject = "Mã xác thực đặt lại mật khẩu DuoQuiz";
  const preheader = `Mã xác thực đặt lại mật khẩu DuoQuiz của bạn là ${cleanCode} (hiệu lực ${expiresInMinutes} phút).`;

  const text = [
    `Xin chào ${greetingName},`,
    "",
    `Chúng tôi nhận được yêu cầu đặt lại mật khẩu cho tài khoản DuoQuiz gắn với email ${email.trim()}.`,
    "",
    `Mã xác thực của bạn: ${cleanCode}`,
    `Mã có hiệu lực trong ${expiresInMinutes} phút và chỉ sử dụng một lần.`,
    "",
    "Nếu bạn không gửi yêu cầu này, bạn có thể bỏ qua email và tài khoản của bạn vẫn an toàn. Vui lòng không chia sẻ mã này cho người khác.",
    "",
    "DuoQuiz",
  ].join("\n");

  const brandHeader = hasInlineLogo
    ? `
                  <tr>
                    <td style="vertical-align:middle;width:48px;padding-right:12px;">
                      <img
                        src="cid:${DUOQUIZ_LOGO_CID}"
                        alt="DuoQuiz"
                        width="48"
                        style="display:block;width:48px;max-width:48px;height:auto;border:0;outline:none;text-decoration:none;"
                      />
                    </td>
                    <td style="vertical-align:middle;">
                      <span style="font-size:19px;font-weight:700;letter-spacing:-0.3px;color:#0F172A;line-height:24px;">
                        DuoQuiz
                      </span>
                    </td>
                  </tr>`
    : `
                  <tr>
                    <td style="vertical-align:middle;">
                      <span style="font-size:19px;font-weight:700;letter-spacing:-0.3px;color:#0F172A;line-height:24px;">
                        DuoQuiz
                      </span>
                    </td>
                  </tr>`;

  const html = `<!DOCTYPE html>
<html lang="vi">
  <head>
    <meta charset="UTF-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1.0" />
    <meta http-equiv="Content-Language" content="vi" />
    <meta name="color-scheme" content="light" />
    <meta name="supported-color-schemes" content="light" />
    <title>${escapeHtml(subject)}</title>
  </head>
  <body style="margin:0;padding:0;background-color:#F3F4F6;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;color:#0F172A;-webkit-font-smoothing:antialiased;">
    <div style="display:none;max-height:0;overflow:hidden;mso-hide:all;font-size:1px;line-height:1px;color:#F3F4F6;opacity:0;">
      ${escapeHtml(preheader)}&nbsp;&zwnj;&nbsp;&zwnj;&nbsp;&zwnj;&nbsp;&zwnj;&nbsp;&zwnj;
    </div>

    <table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0" style="background-color:#F3F4F6;width:100%;">
      <tr>
        <td align="center" style="padding:20px 8px;">
          <table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0" style="max-width:600px;width:100%;background-color:#FFFFFF;border-radius:8px;border:1px solid #E5E7EB;">
            <!-- Header thương hiệu gọn, sạch -->
            <tr>
              <td style="padding:24px 32px 20px 32px;border-bottom:1px solid #F1F5F9;">
                <table role="presentation" cellspacing="0" cellpadding="0" border="0">
                  ${brandHeader}
                </table>
              </td>
            </tr>

            <!-- Nội dung chính -->
            <tr>
              <td style="padding:28px 32px 24px 32px;">
                <h1 style="margin:0 0 14px 0;font-size:20px;font-weight:700;letter-spacing:-0.2px;color:#0F172A;line-height:28px;">
                  Đặt lại mật khẩu
                </h1>

                <p style="margin:0 0 12px 0;font-size:15px;line-height:24px;color:#334155;">
                  Xin chào <strong style="color:#0F172A;">${safeGreetingName}</strong>,
                </p>

                <p style="margin:0 0 24px 0;font-size:15px;line-height:24px;color:#334155;">
                  Chúng tôi nhận được yêu cầu đặt lại mật khẩu cho tài khoản DuoQuiz gắn với email
                  <strong style="color:#0F172A;font-weight:600;">${safeEmail}</strong>. Vui lòng nhập mã xác thực bên dưới vào ứng dụng để tiếp tục.
                </p>

                <!-- Khung mã OTP tối giản, sắc nét -->
                <table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0" style="margin:0 0 24px 0;background-color:#F8FAFC;border:1px solid #E2E8F0;border-radius:8px;">
                  <tr>
                    <td align="center" style="padding:24px 20px 10px 20px;">
                      <span style="display:inline-block;font-family:'SFMono-Regular',Consolas,'Liberation Mono',Menlo,Courier,monospace;font-size:32px;font-weight:700;letter-spacing:8px;padding-left:8px;color:#0F172A;line-height:40px;">
                        ${safeCode}
                      </span>
                    </td>
                  </tr>
                  <tr>
                    <td align="center" style="padding:0 20px 20px 20px;font-size:13px;line-height:19px;color:#64748B;">
                      Mã có hiệu lực trong ${expiresInMinutes} phút và chỉ sử dụng một lần.
                    </td>
                  </tr>
                </table>

                <!-- Ghi chú bảo mật tinh tế, tự nhiên -->
                <p style="margin:0;padding-top:18px;border-top:1px solid #F1F5F9;font-size:13px;line-height:21px;color:#64748B;">
                  Nếu bạn không gửi yêu cầu này, bạn có thể bỏ qua email và tài khoản của bạn vẫn an toàn. Vui lòng không chia sẻ mã xác thực này cho người khác.
                </p>
              </td>
            </tr>

            <!-- Chân trang -->
            <tr>
              <td style="padding:16px 32px 22px 32px;background-color:#F9FAFB;border-top:1px solid #F1F5F9;border-bottom-left-radius:8px;border-bottom-right-radius:8px;">
                <p style="margin:0;font-size:12px;line-height:18px;color:#94A3B8;">
                  Email tự động từ hệ thống DuoQuiz &middot; &copy; ${currentYear} DuoQuiz
                </p>
              </td>
            </tr>
          </table>
        </td>
      </tr>
    </table>
  </body>
</html>`;

  return { subject, text, html };
}
