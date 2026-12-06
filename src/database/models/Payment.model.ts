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
import type { Booking } from './Booking.model.js';

export enum PaymentStatus {
  PENDING = 'PENDING',
  SUCCESS = 'SUCCESS',
  FAILED = 'FAILED',
  REFUNDED = 'REFUNDED',
}

export class Payment extends Model<InferAttributes<Payment>, InferCreationAttributes<Payment>> {
  declare id: CreationOptional<number>;
  declare bookingId: ForeignKey<Booking['id']>;
  declare paymentGateway: string;
  declare transactionRef: string;
  declare gatewayTransId: CreationOptional<string | null>;
  declare idempotencyKey: string;
  declare amount: string;
  declare status: CreationOptional<PaymentStatus>;
  declare rawCallback: CreationOptional<Record<string, unknown> | null>;
  declare paidAt: CreationOptional<Date | null>;
  declare createdAt: CreationOptional<Date>;

  declare booking?: NonAttribute<Booking>;
}

export function initPaymentModel(sequelize: Sequelize): typeof Payment {
  Payment.init(
    {
      id: { type: DataTypes.BIGINT.UNSIGNED, autoIncrement: true, primaryKey: true },
      bookingId: { type: DataTypes.BIGINT.UNSIGNED, allowNull: false, field: 'booking_id' },
      paymentGateway: { type: DataTypes.STRING(30), allowNull: false, field: 'payment_gateway' },
      transactionRef: { type: DataTypes.STRING(100), allowNull: false, unique: true, field: 'transaction_ref' },
      gatewayTransId: { type: DataTypes.STRING(100), allowNull: true, field: 'gateway_trans_id' },
      idempotencyKey: { type: DataTypes.STRING(64), allowNull: false, unique: true, field: 'idempotency_key' },
      amount: { type: DataTypes.DECIMAL(15, 2), allowNull: false },
      status: { type: DataTypes.STRING(20), allowNull: false, defaultValue: PaymentStatus.PENDING },
      rawCallback: { type: DataTypes.JSON, allowNull: true, field: 'raw_callback' },
      paidAt: { type: DataTypes.DATE(3), allowNull: true, field: 'paid_at' },
      createdAt: { type: DataTypes.DATE(3), allowNull: false, defaultValue: DataTypes.NOW, field: 'created_at' },
    },
    {
      sequelize,
      tableName: 'payments',
      timestamps: false,
      underscored: true,
    },
  );
  return Payment;
}
