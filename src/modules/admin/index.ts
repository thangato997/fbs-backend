import { type NextFunction, type Request, type Response, Router } from 'express';
import { UserRole } from '../../database/models/User.model.js';
import { requireRoles } from '../../middlewares/auth.js';
import { asyncHandler } from '../common/apiResponse.js';
import {
  createAdminFlightScheduleController,
  listAdminAircraftsController,
  listAdminAirlinesController,
  listAdminFlightsController,
  updateAdminFlightStatusController,
} from './admin-flights.controller.js';

export const adminRouter = Router();

const allAdminRoles = requireRoles(UserRole.CS_STAFF, UserRole.OPS_ADMIN, UserRole.SUPER_ADMIN);
const opsOrSuperAdmin = requireRoles(UserRole.OPS_ADMIN, UserRole.SUPER_ADMIN);
const superAdminOnly = requireRoles(UserRole.SUPER_ADMIN);

function catalogRbac(req: Request, res: Response, next: NextFunction): void {
  if (req.method === 'GET' || req.method === 'HEAD') {
    allAdminRoles(req, res, next);
    return;
  }
  opsOrSuperAdmin(req, res, next);
}

function flightsRbac(req: Request, res: Response, next: NextFunction): void {
  // Chỉ duy nhất IROPS notify cho phép CS_STAFF gọi; toàn bộ API quản trị lịch bay chỉ dành cho OPS_ADMIN / SUPER_ADMIN
  if (req.method === 'POST' && /^\/\d+\/irops-notify\/?$/.test(req.path)) {
    allAdminRoles(req, res, next);
    return;
  }
  opsOrSuperAdmin(req, res, next);
}

// Baseline guard: only admin/staff roles may access any /admin/* route
adminRouter.use(allAdminRoles);

// Bảng 3 RBAC Matrix route-level guards
adminRouter.use('/dashboard', allAdminRoles);
adminRouter.use('/bookings', allAdminRoles);
adminRouter.use('/refund-exchange-requests', allAdminRoles);

adminRouter.use('/airlines', opsOrSuperAdmin);
adminRouter.use('/airports', catalogRbac);
adminRouter.use('/aircrafts', opsOrSuperAdmin);
adminRouter.use('/flights', flightsRbac);
adminRouter.use('/vouchers', catalogRbac);

adminRouter.use('/reports', superAdminOnly);
adminRouter.use('/users', superAdminOnly);
adminRouter.use('/settings', superAdminOnly);

// BE-24: Admin Flight Schedule & Catalog Routes (ADM-07)
adminRouter.get('/airlines', asyncHandler(listAdminAirlinesController));
adminRouter.get('/aircrafts', asyncHandler(listAdminAircraftsController));
adminRouter.get('/flights', asyncHandler(listAdminFlightsController));
adminRouter.post('/flights', asyncHandler(createAdminFlightScheduleController));
adminRouter.patch('/flights/:id/status', asyncHandler(updateAdminFlightStatusController));
