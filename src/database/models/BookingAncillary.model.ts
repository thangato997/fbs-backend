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

export enum AncillaryType {
  BAGGAGE = 'BAGGAGE',
  SEAT = 'SEAT',
  MEAL = 'MEAL',
  INSURANCE = 'INSURANCE',
}

export class BookingAncillary extends Model<
  InferAttributes<BookingAncillary>,
  InferCreationAttributes<BookingAncillary>
> {
  declare id: CreationOptional<number>;
  declare bookingPassengerId: ForeignKey<BookingPassenger['id']>;
  declare bookingSegmentId: ForeignKey<BookingSegment['id']>;
  declare ancillaryType: AncillaryType;
  declare ancillaryCode: string;
  declare amount: string;
  declare details: CreationOptional<Record<string, unknown> | null>;

  declare passenger?: NonAttribute<BookingPassenger>;
  declare segment?: NonAttribute<BookingSegment>;
}

export function initBookingAncillaryModel(sequelize: Sequelize): typeof BookingAncillary {
  BookingAncillary.init(
    {
      id: { type: DataTypes.BIGINT.UNSIGNED, autoIncrement: true, primaryKey: true },
      bookingPassengerId: {
        type: DataTypes.BIGINT.UNSIGNED,
        allowNull: false,
        field: 'booking_passenger_id',
      },
      bookingSegmentId: {
        type: DataTypes.BIGINT.UNSIGNED,
        allowNull: false,
        field: 'booking_segment_id',
      },
      ancillaryType: { type: DataTypes.STRING(20), allowNull: false, field: 'ancillary_type' },
      ancillaryCode: { type: DataTypes.STRING(40), allowNull: false, field: 'ancillary_code' },
      amount: { type: DataTypes.DECIMAL(15, 2), allowNull: false },
      details: { type: DataTypes.JSON, allowNull: true },
    },
    {
      sequelize,
      tableName: 'booking_ancillaries',
      timestamps: false,
      underscored: true,
    },
  );
  return BookingAncillary;
}
