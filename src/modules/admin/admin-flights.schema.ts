import { z } from 'zod';
import { FlightStatus } from '../../database/models/Flight.model.js';
import { CabinClass } from '../../database/models/FlightFareClass.model.js';

export function isValidCalendarDate(dateStr: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(dateStr)) {
    return false;
  }
  const [y, m, d] = dateStr.split('-').map(Number);
  if (!y || !m || !d || m < 1 || m > 12 || d < 1 || d > 31) {
    return false;
  }
  const candidate = new Date(Date.UTC(y, m - 1, d));
  return (
    candidate.getUTCFullYear() === y &&
    candidate.getUTCMonth() === m - 1 &&
    candidate.getUTCDate() === d
  );
}

export const listAirlinesQuerySchema = z.object({
  isActive: z
    .enum(['true', 'false'])
    .transform((v) => v === 'true')
    .optional(),
  keyword: z.string().trim().max(100).optional(),
});

export const listAircraftsQuerySchema = z.object({
  airlineId: z.coerce.number().int().positive().optional(),
});

export const listAdminFlightsQuerySchema = z.object({
  status: z.nativeEnum(FlightStatus).optional(),
  page: z.coerce.number().int().min(0).default(0),
  size: z.coerce.number().int().min(1).max(100).default(20),
});

const fareClassAllocationSchema = z.object({
  cabinClass: z.nativeEnum(CabinClass),
  classCode: z.string().trim().min(1).max(20),
  fareFamilyName: z.string().trim().min(1).max(80),
  baseFare: z.number().nonnegative(),
  taxAmount: z.number().nonnegative(),
  surcharge: z.number().nonnegative(),
  seatsCapacity: z.number().int().positive(),
});

export const createFlightScheduleSchema = z
  .object({
    flightNumber: z.string().trim().min(2).max(15),
    airlineId: z.number().int().positive(),
    aircraftId: z.number().int().positive(),
    departureAirportId: z.number().int().positive(),
    arrivalAirportId: z.number().int().positive(),
    departureTerminal: z.string().trim().max(10).nullable().optional(),
    arrivalTerminal: z.string().trim().max(10).nullable().optional(),
    departureTime: z.string().datetime({ offset: true }),
    arrivalTime: z.string().datetime({ offset: true }),
    recurrenceDays: z.array(z.number().int().min(1).max(7)).max(7).optional(),
    recurrenceEndDate: z
      .string()
      .refine(isValidCalendarDate, {
        message: 'recurrenceEndDate phải là ngày hợp lệ theo định dạng YYYY-MM-DD.',
      })
      .nullable()
      .optional(),
    fareClassAllocations: z.array(fareClassAllocationSchema).min(1),
  })
  .superRefine((data, ctx) => {
    if (data.departureAirportId === data.arrivalAirportId) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['arrivalAirportId'],
        message: 'Sân bay đến không được trùng sân bay đi.',
      });
    }

    const depMs = Date.parse(data.departureTime);
    const arrMs = Date.parse(data.arrivalTime);
    if (!Number.isFinite(depMs) || !Number.isFinite(arrMs) || arrMs <= depMs) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['arrivalTime'],
        message: 'Thời gian hạ cánh phải sau thời gian khởi hành.',
      });
    }

    if (data.recurrenceDays && data.recurrenceDays.length > 0 && !data.recurrenceEndDate) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['recurrenceEndDate'],
        message: 'Bắt buộc nhập recurrenceEndDate khi chọn lịch bay định kỳ.',
      });
    }

    // Kiểm tra trùng classCode sau khi normalize
    const seenClassCodes = new Set<string>();
    data.fareClassAllocations.forEach((item, index) => {
      const normalized = item.classCode.trim().toUpperCase();
      if (seenClassCodes.has(normalized)) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['fareClassAllocations', index, 'classCode'],
          message: `Mã hạng vé "${normalized}" bị trùng lặp trong cùng chuyến bay.`,
        });
      }
      seenClassCodes.add(normalized);
    });
  });

export const flightIdParamSchema = z.object({
  id: z.coerce.number().int().positive(),
});

export const updateFlightStatusSchema = z
  .object({
    status: z.nativeEnum(FlightStatus),
    delayMinutes: z.number().int().min(0).optional(),
    newDepartureTime: z.string().datetime({ offset: true }).nullable().optional(),
    newArrivalTime: z.string().datetime({ offset: true }).nullable().optional(),
    reason: z.string().trim().max(500).nullable().optional(),
  })
  .superRefine((data, ctx) => {
    if (data.newDepartureTime && data.newArrivalTime) {
      if (Date.parse(data.newArrivalTime) <= Date.parse(data.newDepartureTime)) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['newArrivalTime'],
          message: 'Giờ hạ cánh mới phải sau giờ khởi hành mới.',
        });
      }
    }
  });

export type ListAirlinesQuery = z.infer<typeof listAirlinesQuerySchema>;
export type ListAircraftsQuery = z.infer<typeof listAircraftsQuerySchema>;
export type ListAdminFlightsQuery = z.infer<typeof listAdminFlightsQuerySchema>;
export type CreateFlightScheduleInput = z.infer<typeof createFlightScheduleSchema>;
export type UpdateFlightStatusInput = z.infer<typeof updateFlightStatusSchema>;
