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
import type { BookingAncillary } from './BookingAncillary.model.js';
import type { Flight } from './Flight.model.js';
import type { FlightFareClass } from './FlightFareClass.model.js';
import type { Ticket } from './Ticket.model.js';

export class BookingSegment extends Model<
  InferAttributes<BookingSegment>,
  InferCreationAttributes<BookingSegment>
> {
  declare id: CreationOptional<number>;
  declare bookingId: ForeignKey<Booking['id']>;
  declare flightId: ForeignKey<Flight['id']>;
  declare fareClassId: ForeignKey<FlightFareClass['id']>;
  declare segmentOrder: number;

  declare booking?: NonAttribute<Booking>;
  declare flight?: NonAttribute<Flight>;
  declare fareClass?: NonAttribute<FlightFareClass>;
  declare tickets?: NonAttribute<Ticket[]>;
  declare ancillaries?: NonAttribute<BookingAncillary[]>;
}

export function initBookingSegmentModel(sequelize: Sequelize): typeof BookingSegment {
  BookingSegment.init(
    {
      id: { type: DataTypes.BIGINT.UNSIGNED, autoIncrement: true, primaryKey: true },
      bookingId: { type: DataTypes.BIGINT.UNSIGNED, allowNull: false, field: 'booking_id' },
      flightId: { type: DataTypes.BIGINT.UNSIGNED, allowNull: false, field: 'flight_id' },
      fareClassId: { type: DataTypes.BIGINT.UNSIGNED, allowNull: false, field: 'fare_class_id' },
      segmentOrder: { type: DataTypes.INTEGER, allowNull: false, field: 'segment_order' },
    },
    {
      sequelize,
      tableName: 'booking_segments',
      timestamps: false,
      underscored: true,
    },
  );
  return BookingSegment;
}
