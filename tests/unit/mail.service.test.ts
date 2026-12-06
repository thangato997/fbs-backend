import { describe, expect, it, vi } from 'vitest';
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
