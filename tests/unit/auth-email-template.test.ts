import { describe, expect, it } from "vitest";
import {
  buildPasswordResetEmailTemplate,
  DUOQUIZ_LOGO_CID,
} from "../../src/modules/auth/auth.email-template.js";
import { resolveDuoQuizLogoPath } from "../../src/modules/auth/auth.mailer.js";

describe("auth password reset email template", () => {
  it("renders clean minimal Vietnamese HTML email with CID inline logo, OTP code, recipient name and security note", () => {
    const rendered = buildPasswordResetEmailTemplate({
      email: "student@hcmut.edu.vn",
      code: "711092",
      recipientName: "Nguyễn Chí Công",
      expiresInMinutes: 10,
      hasInlineLogo: true,
    });

    expect(rendered.subject).toBe("Mã xác thực đặt lại mật khẩu DuoQuiz");
    expect(rendered.html).toContain('<html lang="vi">');
    expect(rendered.html).toContain(`src="cid:${DUOQUIZ_LOGO_CID}"`);
    expect(rendered.html).toContain("max-width:600px");
    expect(rendered.html).toContain("border-radius:8px");
    expect(rendered.html).not.toContain("linear-gradient");
    expect(rendered.html).toContain("711092");
    expect(rendered.html).toContain("Hồ Chí Công");
    expect(rendered.html).toContain(
      "student&#8203;@hcmut&#8203;.edu&#8203;.vn",
    );
    expect(rendered.html).toContain(
      "Mã có hiệu lực trong 10 phút và chỉ sử dụng một lần.",
    );
    expect(rendered.html).toContain(
      "Vui lòng không chia sẻ mã xác thực này cho người khác.",
    );
    expect(rendered.text).toContain("Mã xác thực của bạn: 711092");
    expect(rendered.text).toContain("Xin chào Hồ Chí Công");
  });

  it("escapes HTML special characters in recipient name and email to prevent injection", () => {
    const rendered = buildPasswordResetEmailTemplate({
      email: "test+tag@example.com",
      code: "042819",
      recipientName: '<script>alert("xss")</script>',
      hasInlineLogo: false,
    });

    expect(rendered.html).not.toContain("<script>");
    expect(rendered.html).toContain(
      "&lt;script&gt;alert(&quot;xss&quot;)&lt;/script&gt;",
    );
    expect(rendered.html).not.toContain(`src="cid:${DUOQUIZ_LOGO_CID}"`);
  });

  it("falls back to polite generic greeting when recipient name is absent", () => {
    const rendered = buildPasswordResetEmailTemplate({
      email: "user@example.com",
      code: "123456",
      recipientName: "   ",
    });

    expect(rendered.html).toContain(
      'Xin chào <strong style="color:#0F172A;">bạn</strong>',
    );
    expect(rendered.text).toContain("Xin chào bạn,");
  });

  it("locates the bundled DuoQuiz logo file on disk for CID inline attachment", () => {
    const logoPath = resolveDuoQuizLogoPath();
    expect(logoPath).not.toBeNull();
    expect(logoPath?.endsWith("logo-duoquiz.jpg")).toBe(true);
  });
});
