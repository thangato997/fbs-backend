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
import type { User } from './User.model.js';

export enum RefundExchangeRequestType {
  REFUND = 'REFUND',
  EXCHANGE = 'EXCHANGE',
}

export enum RefundExchangeRequestStatus {
  PENDING = 'PENDING',
  APPROVED_REFUNDING = 'APPROVED_REFUNDING',
  COMPLETED = 'COMPLETED',
  REJECTED = 'REJECTED',
}

export class RefundExchangeRequest extends Model<
  InferAttributes<RefundExchangeRequest>,
  InferCreationAttributes<RefundExchangeRequest>
> {
  declare id: CreationOptional<number>;
  declare bookingId: ForeignKey<Booking['id']>;
  declare requestType: RefundExchangeRequestType;
  declare isInvoluntary: CreationOptional<boolean>;
  declare penaltyFee: CreationOptional<string>;
  declare fareDifference: CreationOptional<string>;
  declare refundAmount: CreationOptional<string>;
  declare reason: string;
  declare status: CreationOptional<RefundExchangeRequestStatus>;
  declare approvedBy: CreationOptional<ForeignKey<User['id']> | null>;
  declare staffNote: CreationOptional<string | null>;
  declare createdAt: CreationOptional<Date>;
  declare updatedAt: CreationOptional<Date>;

  declare booking?: NonAttribute<Booking>;
  declare approver?: NonAttribute<User | null>;
}

export function initRefundExchangeRequestModel(sequelize: Sequelize): typeof RefundExchangeRequest {
  RefundExchangeRequest.init(
    {
      id: { type: DataTypes.BIGINT.UNSIGNED, autoIncrement: true, primaryKey: true },
      bookingId: { type: DataTypes.BIGINT.UNSIGNED, allowNull: false, field: 'booking_id' },
      requestType: { type: DataTypes.STRING(20), allowNull: false, field: 'request_type' },
      isInvoluntary: { type: DataTypes.BOOLEAN, allowNull: false, defaultValue: false, field: 'is_involuntary' },
      penaltyFee: { type: DataTypes.DECIMAL(15, 2), allowNull: false, defaultValue: '0.00', field: 'penalty_fee' },
      fareDifference: {
        type: DataTypes.DECIMAL(15, 2),
        allowNull: false,
        defaultValue: '0.00',
        field: 'fare_difference',
      },
      refundAmount: { type: DataTypes.DECIMAL(15, 2), allowNull: false, defaultValue: '0.00', field: 'refund_amount' },
      reason: { type: DataTypes.TEXT, allowNull: false },
      status: {
        type: DataTypes.STRING(30),
        allowNull: false,
        defaultValue: RefundExchangeRequestStatus.PENDING,
      },
      approvedBy: { type: DataTypes.BIGINT.UNSIGNED, allowNull: true, field: 'approved_by' },
      staffNote: { type: DataTypes.TEXT, allowNull: true, field: 'staff_note' },
      createdAt: { type: DataTypes.DATE(3), allowNull: false, field: 'created_at' },
      updatedAt: { type: DataTypes.DATE(3), allowNull: false, field: 'updated_at' },
    },
    {
      sequelize,
      tableName: 'refund_exchange_requests',
      timestamps: true,
      underscored: true,
    },
  );
  return RefundExchangeRequest;
}
