import nodemailer, { type Transporter } from 'nodemailer';
import { env } from '../../config/env.js';
import { logger } from '../../config/logger.js';

export interface SendMailOptions {
  to: string;
  subject: string;
  text: string;
  html?: string;
}

function escapeHtml(value: string): string {
  return value.replace(/[&<>"']/g, (char) => {
    switch (char) {
      case '&':
        return '&amp;';
      case '<':
        return '&lt;';
      case '>':
        return '&gt;';
      case '"':
        return '&quot;';
      default:
        return '&#39;';
    }
  });
}

export class MailService {
  private readonly transporter: Transporter;

  constructor() {
    this.transporter = nodemailer.createTransport({
      host: env.MAILPIT_HOST,
      port: env.MAILPIT_SMTP_PORT,
      secure: false,
      auth: env.MAIL_USERNAME
        ? {
            user: env.MAIL_USERNAME,
            pass: env.MAIL_PASSWORD,
          }
        : undefined,
      connectionTimeout: env.MAIL_TIMEOUT_MS,
      greetingTimeout: env.MAIL_TIMEOUT_MS,
      socketTimeout: env.MAIL_TIMEOUT_MS,
    });
  }

  /**
   * Sends an email via configured SMTP (Mailpit in dev/test) with short timeouts.
   * Logs and returns false on transport failure so callers do not hang when Mailpit is offline.
   */
  async sendMail(options: SendMailOptions): Promise<boolean> {
    try {
      await this.transporter.sendMail({
        from: env.MAIL_FROM,
        to: options.to,
        subject: options.subject,
        text: options.text,
        html: options.html,
      });
      return true;
    } catch (error) {
      logger.warn(
        { err: error, to: options.to, subject: options.subject },
        'Failed to send email via SMTP',
      );
      return false;
    }
  }

  /**
   * Sends a 6-digit OTP verification email.
   */
  async sendOtpEmail(to: string, otpCode: string, expiresMinutes = 3): Promise<boolean> {
    const subject = '[FBS] Mã xác thực OTP tài khoản / Account Verification OTP';
    const text = [
      `Mã OTP xác thực tài khoản của bạn là: ${otpCode}`,
      `Mã có hiệu lực trong ${expiresMinutes} phút. Vui lòng không chia sẻ mã này cho bất kỳ ai.`,
      '',
      `Your account verification OTP code is: ${otpCode}`,
      `This code is valid for ${expiresMinutes} minutes. Do not share it with anyone.`,
    ].join('\n');

    const html = `
      <div style="font-family: Arial, sans-serif; line-height: 1.6; color: #1f2937;">
        <h2 style="margin-bottom: 8px;">Xác thực tài khoản / Account Verification</h2>
        <p>Mã OTP của bạn là / Your OTP code is:</p>
        <p style="font-size: 28px; font-weight: bold; letter-spacing: 6px; color: #0f172a; margin: 16px 0;">
          ${otpCode}
        </p>
        <p>Mã có hiệu lực trong <strong>${expiresMinutes} phút</strong>. Vui lòng không chia sẻ mã này.</p>
        <p style="color: #6b7280; font-size: 13px;">This code is valid for ${expiresMinutes} minutes. Please do not share it with anyone.</p>
      </div>
    `.trim();

    return this.sendMail({ to, subject, text, html });
  }

  /**
   * Sends a password reset email containing a single-use token and frontend reset link.
   */
  async sendPasswordResetEmail(
    to: string,
    resetToken: string,
    expiresMinutes = 15,
  ): Promise<boolean> {
    const subject = '[FBS] Đặt lại mật khẩu / Password Reset';
    const baseUrl = env.FRONTEND_URL.replace(/\/+$/, '');
    const resetLink = `${baseUrl}/reset-password?token=${encodeURIComponent(resetToken)}`;
    const text = [
      'Bạn đã yêu cầu đặt lại mật khẩu cho tài khoản FBS của mình.',
      `Nhấn vào liên kết sau để đặt lại mật khẩu: ${resetLink}`,
      `Hoặc dùng mã đặt lại mật khẩu: ${resetToken}`,
      `Liên kết và mã có hiệu lực trong ${expiresMinutes} phút và chỉ sử dụng được 1 lần.`,
      'Nếu bạn không yêu cầu thao tác này, vui lòng bỏ qua email này.',
      '',
      'You requested a password reset for your FBS account.',
      `Open this link to reset your password: ${resetLink}`,
      `Or use this password reset token: ${resetToken}`,
      `This link and token are valid for ${expiresMinutes} minutes and can only be used once.`,
      'If you did not request this, you can safely ignore this email.',
    ].join('\n');

    const safeLink = escapeHtml(resetLink);
    const safeToken = escapeHtml(resetToken);
    const html = `
      <div style="font-family: Arial, sans-serif; line-height: 1.6; color: #1f2937;">
        <h2 style="margin-bottom: 8px;">Đặt lại mật khẩu / Password Reset</h2>
        <p>Bạn đã yêu cầu đặt lại mật khẩu cho tài khoản FBS của mình.</p>
        <p><a href="${safeLink}" style="color: #0f172a; font-weight: bold;">Đặt lại mật khẩu / Reset password</a></p>
        <p>Hoặc dùng mã đặt lại mật khẩu / Or use this password reset token:</p>
        <p style="font-size: 18px; font-weight: bold; letter-spacing: 1px; color: #0f172a; margin: 16px 0; word-break: break-all;">
          ${safeToken}
        </p>
        <p>Liên kết và mã có hiệu lực trong <strong>${expiresMinutes} phút</strong> và chỉ sử dụng được 1 lần.</p>
        <p style="color: #6b7280; font-size: 13px;">This link and token are valid for ${expiresMinutes} minutes and can only be used once.</p>
      </div>
    `.trim();

    return this.sendMail({ to, subject, text, html });
  }
}

export const mailService = new MailService();
