import { z } from 'zod';

const PASSWORD_REGEX = /^(?=.*[a-z])(?=.*[A-Z])(?=.*\d)(?=.*[^A-Za-z0-9]).{8,}$/;
const NORMALIZED_VN_PHONE_REGEX = /^0[1-9]\d{8,9}$/;
const passwordSchema = z
  .string()
  .min(8, 'Password must be at least 8 characters')
  .max(128)
  .regex(
    PASSWORD_REGEX,
    'Password must contain uppercase, lowercase, digit, and special character',
  );

export function normalizeVietnamesePhone(raw: string): string {
  const trimmed = raw.trim();
  if (trimmed.startsWith('+84')) {
    return `0${trimmed.slice(3)}`;
  }
  return trimmed;
}

export const registerSchema = z.object({
  email: z.string().trim().email('Invalid email address').max(120),
  phone: z
    .string()
    .trim()
    .transform(normalizeVietnamesePhone)
    .refine((val) => NORMALIZED_VN_PHONE_REGEX.test(val) && val.length <= 20, {
      message: 'Invalid phone number format',
    }),
  fullName: z.string().trim().min(1, 'Full name is required').max(120),
  password: passwordSchema,
});

export const loginSchema = z.object({
  identifier: z.string().trim().min(1, 'Identifier is required').max(120),
  password: z.string().min(1, 'Password is required').max(128),
  rememberMe: z.boolean().optional().default(false),
});

export const refreshSchema = z.object({
  refreshToken: z.string().trim().min(1, 'Refresh token is required'),
});

export const logoutSchema = z
  .object({
    refreshToken: z.string().trim().min(1, 'Refresh token cannot be empty').optional(),
    allDevices: z.boolean().optional().default(false),
  })
  .default({ allDevices: false });

export const verifyOtpSchema = z.object({
  identifier: z.string().trim().min(1, 'Identifier is required').max(120),
  otpCode: z
    .string()
    .trim()
    .regex(/^\d{6}$/, 'OTP code must be 6 digits'),
});

export const resendOtpSchema = z.object({
  identifier: z.string().trim().min(1, 'Identifier is required').max(120),
});

export const forgotPasswordSchema = z.object({
  email: z.string().trim().email('Invalid email address').max(120),
});

export const resetPasswordSchema = z.object({
  token: z.string().trim().min(1, 'Reset token is required').max(512),
  newPassword: passwordSchema,
});

export type RegisterInput = z.infer<typeof registerSchema>;
export type LoginInput = z.infer<typeof loginSchema>;
export type RefreshInput = z.infer<typeof refreshSchema>;
export type LogoutInput = z.infer<typeof logoutSchema>;
export type VerifyOtpInput = z.infer<typeof verifyOtpSchema>;
export type ResendOtpInput = z.infer<typeof resendOtpSchema>;
export type ForgotPasswordInput = z.infer<typeof forgotPasswordSchema>;
export type ResetPasswordInput = z.infer<typeof resetPasswordSchema>;
