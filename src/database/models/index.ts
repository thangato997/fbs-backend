import type { Sequelize } from 'sequelize';
import { Aircraft, initAircraftModel } from './Aircraft.model.js';
import { Airline, initAirlineModel } from './Airline.model.js';
import { Airport, initAirportModel } from './Airport.model.js';
import { AuditLog, initAuditLogModel } from './AuditLog.model.js';
import { AuthToken, AuthTokenType, initAuthTokenModel } from './AuthToken.model.js';
import { Booking, BookingStatus, initBookingModel, type VatInvoiceInfo } from './Booking.model.js';
import {
  AncillaryType,
  BookingAncillary,
  initBookingAncillaryModel,
} from './BookingAncillary.model.js';
import {
  BookingPassenger,
  initBookingPassengerModel,
  PassengerType,
} from './BookingPassenger.model.js';
import { BookingSegment, initBookingSegmentModel } from './BookingSegment.model.js';
import { Flight, FlightStatus, initFlightModel } from './Flight.model.js';
import {
  CabinClass,
  FlightFareClass,
  initFlightFareClassModel,
} from './FlightFareClass.model.js';
import { initPaymentModel, Payment, PaymentStatus } from './Payment.model.js';
import { DiscountType, initPromotionModel, Promotion } from './Promotion.model.js';
import {
  initRefundExchangeRequestModel,
  RefundExchangeRequest,
  RefundExchangeRequestStatus,
  RefundExchangeRequestType,
} from './RefundExchangeRequest.model.js';
import {
  DocumentType,
  initSavedPassengerModel,
  PassengerGender,
  SavedPassenger,
} from './SavedPassenger.model.js';
import {
  initSeatInventoryModel,
  SeatInventory,
  SeatStatus,
  SeatType,
} from './SeatInventory.model.js';
import { initTicketModel, Ticket, TicketStatus } from './Ticket.model.js';
import { initUserModel, User, UserRole, UserStatus } from './User.model.js';

let initialized = false;

export function initModels(sequelize: Sequelize): void {
  if (initialized) {
    return;
  }

  initUserModel(sequelize);
  initSavedPassengerModel(sequelize);
  initAuthTokenModel(sequelize);
  initAirlineModel(sequelize);
  initAirportModel(sequelize);
  initAircraftModel(sequelize);
  initFlightModel(sequelize);
  initFlightFareClassModel(sequelize);
  initSeatInventoryModel(sequelize);
  initPromotionModel(sequelize);
  initBookingModel(sequelize);
  initBookingSegmentModel(sequelize);
  initBookingPassengerModel(sequelize);
  initTicketModel(sequelize);
  initBookingAncillaryModel(sequelize);
  initPaymentModel(sequelize);
  initRefundExchangeRequestModel(sequelize);
  initAuditLogModel(sequelize);

  // User associations
  User.hasMany(SavedPassenger, { foreignKey: 'userId', as: 'savedPassengers' });
  SavedPassenger.belongsTo(User, { foreignKey: 'userId', as: 'user' });

  User.hasMany(AuthToken, { foreignKey: 'userId', as: 'authTokens' });
  AuthToken.belongsTo(User, { foreignKey: 'userId', as: 'user' });

  User.hasMany(Booking, { foreignKey: 'userId', as: 'bookings' });
  Booking.belongsTo(User, { foreignKey: 'userId', as: 'user' });

  User.hasMany(RefundExchangeRequest, { foreignKey: 'approvedBy', as: 'approvedRequests' });
  RefundExchangeRequest.belongsTo(User, { foreignKey: 'approvedBy', as: 'approver' });

  User.hasMany(AuditLog, { foreignKey: 'userId', as: 'auditLogs' });
  AuditLog.belongsTo(User, { foreignKey: 'userId', as: 'user' });

  // Airline, Airport, Aircraft, Flight associations
  Airline.hasMany(Aircraft, { foreignKey: 'airlineId', as: 'aircrafts' });
  Aircraft.belongsTo(Airline, { foreignKey: 'airlineId', as: 'airline' });

  Airline.hasMany(Flight, { foreignKey: 'airlineId', as: 'flights' });
  Flight.belongsTo(Airline, { foreignKey: 'airlineId', as: 'airline' });

  Aircraft.hasMany(Flight, { foreignKey: 'aircraftId', as: 'flights' });
  Flight.belongsTo(Aircraft, { foreignKey: 'aircraftId', as: 'aircraft' });

  Airport.hasMany(Flight, { foreignKey: 'departureAirportId', as: 'departingFlights' });
  Flight.belongsTo(Airport, { foreignKey: 'departureAirportId', as: 'departureAirport' });

  Airport.hasMany(Flight, { foreignKey: 'arrivalAirportId', as: 'arrivingFlights' });
  Flight.belongsTo(Airport, { foreignKey: 'arrivalAirportId', as: 'arrivalAirport' });

  Flight.hasMany(FlightFareClass, { foreignKey: 'flightId', as: 'fareClasses' });
  FlightFareClass.belongsTo(Flight, { foreignKey: 'flightId', as: 'flight' });

  Flight.hasMany(SeatInventory, { foreignKey: 'flightId', as: 'seatInventories' });
  SeatInventory.belongsTo(Flight, { foreignKey: 'flightId', as: 'flight' });

  Flight.hasMany(BookingSegment, { foreignKey: 'flightId', as: 'bookingSegments' });
  BookingSegment.belongsTo(Flight, { foreignKey: 'flightId', as: 'flight' });

  FlightFareClass.hasMany(BookingSegment, { foreignKey: 'fareClassId', as: 'bookingSegments' });
  BookingSegment.belongsTo(FlightFareClass, { foreignKey: 'fareClassId', as: 'fareClass' });

  // Promotion & Booking associations
  Promotion.hasMany(Booking, { foreignKey: 'promotionId', as: 'bookings' });
  Booking.belongsTo(Promotion, { foreignKey: 'promotionId', as: 'promotion' });

  Booking.hasMany(BookingSegment, { foreignKey: 'bookingId', as: 'segments' });
  BookingSegment.belongsTo(Booking, { foreignKey: 'bookingId', as: 'booking' });

  Booking.hasMany(BookingPassenger, { foreignKey: 'bookingId', as: 'passengers' });
  BookingPassenger.belongsTo(Booking, { foreignKey: 'bookingId', as: 'booking' });

  BookingPassenger.hasMany(BookingPassenger, {
    foreignKey: 'accompanyingAdtId',
    as: 'accompaniedInfants',
  });
  BookingPassenger.belongsTo(BookingPassenger, {
    foreignKey: 'accompanyingAdtId',
    as: 'accompanyingAdt',
  });

  BookingPassenger.hasMany(Ticket, { foreignKey: 'bookingPassengerId', as: 'tickets' });
  Ticket.belongsTo(BookingPassenger, { foreignKey: 'bookingPassengerId', as: 'passenger' });

  BookingSegment.hasMany(Ticket, { foreignKey: 'bookingSegmentId', as: 'tickets' });
  Ticket.belongsTo(BookingSegment, { foreignKey: 'bookingSegmentId', as: 'segment' });

  BookingPassenger.hasMany(BookingAncillary, {
    foreignKey: 'bookingPassengerId',
    as: 'ancillaries',
  });
  BookingAncillary.belongsTo(BookingPassenger, {
    foreignKey: 'bookingPassengerId',
    as: 'passenger',
  });

  BookingSegment.hasMany(BookingAncillary, {
    foreignKey: 'bookingSegmentId',
    as: 'ancillaries',
  });
  BookingAncillary.belongsTo(BookingSegment, {
    foreignKey: 'bookingSegmentId',
    as: 'segment',
  });

  Booking.hasMany(Payment, { foreignKey: 'bookingId', as: 'payments' });
  Payment.belongsTo(Booking, { foreignKey: 'bookingId', as: 'booking' });

  Booking.hasMany(RefundExchangeRequest, {
    foreignKey: 'bookingId',
    as: 'refundExchangeRequests',
  });
  RefundExchangeRequest.belongsTo(Booking, { foreignKey: 'bookingId', as: 'booking' });

  initialized = true;
}

export {
  Aircraft,
  Airline,
  Airport,
  AncillaryType,
  AuditLog,
  AuthToken,
  AuthTokenType,
  Booking,
  BookingAncillary,
  BookingPassenger,
  BookingSegment,
  BookingStatus,
  CabinClass,
  DiscountType,
  DocumentType,
  Flight,
  FlightFareClass,
  FlightStatus,
  PassengerGender,
  PassengerType,
  Payment,
  PaymentStatus,
  Promotion,
  RefundExchangeRequest,
  RefundExchangeRequestStatus,
  RefundExchangeRequestType,
  SavedPassenger,
  SeatInventory,
  SeatStatus,
  SeatType,
  Ticket,
  TicketStatus,
  User,
  UserRole,
  UserStatus,
  type VatInvoiceInfo,
};
