import { Router } from 'express';
import { validate } from '../../middlewares/validate.js';
import { asyncHandler } from '../common/apiResponse.js';
import { memberController } from './member.controller.js';
import {
  memberBookingsQuerySchema,
  savePassengerSchema,
  savedPassengerIdParamsSchema,
  updateMemberProfileSchema,
} from './member.schema.js';

export const memberRouter = Router();

memberRouter.get(
  '/profile',
  asyncHandler((req, res) => memberController.getProfile(req, res)),
);

memberRouter.put(
  '/profile',
  validate({ body: updateMemberProfileSchema }),
  asyncHandler((req, res) => memberController.updateProfile(req, res)),
);

memberRouter.get(
  '/saved-passengers',
  asyncHandler((req, res) => memberController.listSavedPassengers(req, res)),
);

memberRouter.post(
  '/saved-passengers',
  validate({ body: savePassengerSchema }),
  asyncHandler((req, res) => memberController.createSavedPassenger(req, res)),
);

memberRouter.delete(
  '/saved-passengers/:id',
  validate({ params: savedPassengerIdParamsSchema }),
  asyncHandler((req, res) => memberController.deleteSavedPassenger(req, res)),
);

memberRouter.get(
  '/bookings',
  validate({ query: memberBookingsQuerySchema }),
  asyncHandler((req, res) => memberController.listBookings(req, res)),
);
