import { z } from 'zod';

const PASSWORD_REGEX = /^(?=.*[a-z])(?=.*[A-Z])(?=.*\d)(?=.*[^A-Za-z0-9]).{8,}$/;
const PHONE_REGEX = /^(?:\+84|0)\d{9,10}$/;

export const registerSchema = z.object({
  email: z.string().trim().email('Invalid email address').max(120),
  phone: z
    .string()
    .trim()
    .regex(PHONE_REGEX, 'Invalid phone number format')
    .max(20),
  fullName: z.string().trim().min(1, 'Full name is required').max(120),
  password: z
    .string()
    .min(8, 'Password must be at least 8 characters')
    .max(128)
    .regex(
      PASSWORD_REGEX,
      'Password must contain uppercase, lowercase, digit, and special character',
    ),
});

export const loginSchema = z.object({
  identifier: z.string().trim().min(1, 'Identifier is required').max(120),
  password: z.string().min(1, 'Password is required').max(128),
  rememberMe: z.boolean().optional().default(false),
});

export const refreshSchema = z.object({
  refreshToken: z.string().trim().min(1, 'Refresh token is required'),
});

export type RegisterInput = z.infer<typeof registerSchema>;
export type LoginInput = z.infer<typeof loginSchema>;
export type RefreshInput = z.infer<typeof refreshSchema>;
