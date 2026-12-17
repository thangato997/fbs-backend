import { describe, expect, it, vi } from 'vitest';
import { env } from '../../src/config/env.js';
import { MailService } from '../../src/modules/common/mail.service.js';

describe('MailService (BE-04-1)', () => {
  it('sends OTP email via nodemailer transporter and returns true on success', async () => {
    const service = new MailService();
    const sendMailSpy = vi
      .spyOn((service as unknown as { transporter: { sendMail: (opts: unknown) => Promise<unknown> } }).transporter, 'sendMail')
      .mockResolvedValueOnce({ messageId: 'msg-1' });

    const ok = await service.sendOtpEmail('user@example.com', '842910', 3);

    expect(ok).toBe(true);
    expect(sendMailSpy).toHaveBeenCalledTimes(1);
    const payload = sendMailSpy.mock.calls[0]![0] as { to: string; subject: string; text: string; html: string };
    expect(payload.to).toBe('user@example.com');
    expect(payload.text).toContain('842910');
    expect(payload.html).toContain('842910');
  });

  it('catches SMTP errors/timeouts and returns false without throwing', async () => {
    const service = new MailService();
    vi.spyOn(
      (service as unknown as { transporter: { sendMail: (opts: unknown) => Promise<unknown> } }).transporter,
      'sendMail',
    ).mockRejectedValueOnce(new Error('ETIMEDOUT'));

    const ok = await service.sendOtpEmail('user@example.com', '123456', 3);
    expect(ok).toBe(false);
  });
});

describe('MailService password reset email (BE-05)', () => {
  it('sends a bilingual reset email containing the one-time token and frontend reset link', async () => {
    const service = new MailService();
    const sendMailSpy = vi
      .spyOn(
        (service as unknown as { transporter: { sendMail: (opts: unknown) => Promise<unknown> } }).transporter,
        'sendMail',
      )
      .mockResolvedValueOnce({ messageId: 'msg-reset-1' });

    const token = 'a'.repeat(64);
    const ok = await service.sendPasswordResetEmail('user@example.com', token, 15);

    expect(ok).toBe(true);
    expect(sendMailSpy).toHaveBeenCalledTimes(1);
    const payload = sendMailSpy.mock.calls[0]![0] as { to: string; subject: string; text: string; html: string };
    expect(payload.to).toBe('user@example.com');
    expect(payload.text).toContain(token);
    expect(payload.html).toContain(token);
    expect(payload.text).toContain(env.FRONTEND_URL);
    expect(payload.text).toContain('/reset-password?token=');
    expect(payload.html).toContain(`${env.FRONTEND_URL}/reset-password?token=${token}`);
    expect(payload.text).toContain('15');
  });

  it('catches SMTP errors/timeouts while sending a reset email and returns false without throwing', async () => {
    const service = new MailService();
    vi.spyOn(
      (service as unknown as { transporter: { sendMail: (opts: unknown) => Promise<unknown> } }).transporter,
      'sendMail',
    ).mockRejectedValueOnce(new Error('ETIMEDOUT'));

    const ok = await service.sendPasswordResetEmail('user@example.com', 'b'.repeat(64), 15);
    expect(ok).toBe(false);
  });
});
