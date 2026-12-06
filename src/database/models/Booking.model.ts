import {
  type CreationOptional,
  DataTypes,
  type ForeignKey,
  type InferAttributes,
  type InferCreationAttributes,
  Model,
  type NonAttribute,
  type Sequelize,
} from 'sequelize';
import type { BookingPassenger } from './BookingPassenger.model.js';
import type { BookingSegment } from './BookingSegment.model.js';
import type { Payment } from './Payment.model.js';
import type { Promotion } from './Promotion.model.js';
import type { RefundExchangeRequest } from './RefundExchangeRequest.model.js';
import type { User } from './User.model.js';

export enum BookingStatus {
  DRAFT = 'DRAFT',
  PENDING_PAYMENT = 'PENDING_PAYMENT',
  PAID_PENDING_TICKET = 'PAID_PENDING_TICKET',
  TICKETED = 'TICKETED',
  TICKETING_FAILED = 'TICKETING_FAILED',
  LATE_PAYMENT = 'LATE_PAYMENT',
  EXPIRED = 'EXPIRED',
  CANCELLED = 'CANCELLED',
  SCHEDULE_CHANGED = 'SCHEDULE_CHANGED',
  CHANGE_REQUESTED = 'CHANGE_REQUESTED',
  EXCHANGED = 'EXCHANGED',
  REFUND_REQUESTED = 'REFUND_REQUESTED',
  REFUNDED = 'REFUNDED',
}

export interface VatInvoiceInfo {
  taxCode: string;
  companyName: string;
  address: string;
  email: string;
  invoiceNumber?: string;
  issuedAt?: string;
}

export class Booking extends Model<InferAttributes<Booking>, InferCreationAttributes<Booking>> {
  declare id: CreationOptional<number>;
  declare bookingCode: string;
  declare userId: ForeignKey<User['id']> | null;
  declare promotionId: ForeignKey<Promotion['id']> | null;
  declare contactFullName: string;
  declare contactEmail: string;
  declare contactPhone: string;
  declare status: CreationOptional<BookingStatus>;
  declare totalBaseFare: CreationOptional<string>;
  declare totalTax: CreationOptional<string>;
  declare totalServiceFee: CreationOptional<string>;
  declare totalAncillary: CreationOptional<string>;
  declare discountAmount: CreationOptional<string>;
  declare grandTotal: string;
  declare currency: CreationOptional<string>;
  declare idempotencyKey: string;
  declare ttlExpiresAt: Date;
  declare vatInvoiceInfo: CreationOptional<VatInvoiceInfo | null>;
  declare createdAt: CreationOptional<Date>;
  declare updatedAt: CreationOptional<Date>;

  declare user?: NonAttribute<User | null>;
  declare promotion?: NonAttribute<Promotion | null>;
  declare segments?: NonAttribute<BookingSegment[]>;
  declare passengers?: NonAttribute<BookingPassenger[]>;
  declare payments?: NonAttribute<Payment[]>;
  declare refundExchangeRequests?: NonAttribute<RefundExchangeRequest[]>;
}

export function initBookingModel(sequelize: Sequelize): typeof Booking {
  Booking.init(
    {
      id: { type: DataTypes.BIGINT.UNSIGNED, autoIncrement: true, primaryKey: true },
      bookingCode: { type: DataTypes.CHAR(6), allowNull: false, unique: true, field: 'booking_code' },
      userId: { type: DataTypes.BIGINT.UNSIGNED, allowNull: true, field: 'user_id' },
      promotionId: { type: DataTypes.BIGINT.UNSIGNED, allowNull: true, field: 'promotion_id' },
      contactFullName: { type: DataTypes.STRING(120), allowNull: false, field: 'contact_full_name' },
      contactEmail: { type: DataTypes.STRING(120), allowNull: false, field: 'contact_email' },
      contactPhone: { type: DataTypes.STRING(20), allowNull: false, field: 'contact_phone' },
      status: { type: DataTypes.STRING(30), allowNull: false, defaultValue: BookingStatus.PENDING_PAYMENT },
      totalBaseFare: { type: DataTypes.DECIMAL(15, 2), allowNull: false, defaultValue: '0.00', field: 'total_base_fare' },
      totalTax: { type: DataTypes.DECIMAL(15, 2), allowNull: false, defaultValue: '0.00', field: 'total_tax' },
      totalServiceFee: {
        type: DataTypes.DECIMAL(15, 2),
        allowNull: false,
        defaultValue: '0.00',
        field: 'total_service_fee',
      },
      totalAncillary: {
        type: DataTypes.DECIMAL(15, 2),
        allowNull: false,
        defaultValue: '0.00',
        field: 'total_ancillary',
      },
      discountAmount: {
        type: DataTypes.DECIMAL(15, 2),
        allowNull: false,
        defaultValue: '0.00',
        field: 'discount_amount',
      },
      grandTotal: { type: DataTypes.DECIMAL(15, 2), allowNull: false, field: 'grand_total' },
      currency: { type: DataTypes.CHAR(3), allowNull: false, defaultValue: 'VND' },
      idempotencyKey: { type: DataTypes.STRING(64), allowNull: false, unique: true, field: 'idempotency_key' },
      ttlExpiresAt: { type: DataTypes.DATE(3), allowNull: false, field: 'ttl_expires_at' },
      vatInvoiceInfo: { type: DataTypes.JSON, allowNull: true, field: 'vat_invoice_info' },
      createdAt: { type: DataTypes.DATE(3), allowNull: false, field: 'created_at' },
      updatedAt: { type: DataTypes.DATE(3), allowNull: false, field: 'updated_at' },
    },
    {
      sequelize,
      tableName: 'bookings',
      timestamps: true,
      underscored: true,
    },
  );
  return Booking;
}
