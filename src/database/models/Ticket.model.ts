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

export enum TicketStatus {
  ISSUED = 'ISSUED',
  VOID = 'VOID',
  REFUNDED = 'REFUNDED',
  EXCHANGED = 'EXCHANGED',
}

export class Ticket extends Model<InferAttributes<Ticket>, InferCreationAttributes<Ticket>> {
  declare id: CreationOptional<number>;
  declare bookingPassengerId: ForeignKey<BookingPassenger['id']>;
  declare bookingSegmentId: ForeignKey<BookingSegment['id']>;
  declare ticketNumber: string;
  declare status: CreationOptional<TicketStatus>;
  declare issuedAt: CreationOptional<Date>;

  declare passenger?: NonAttribute<BookingPassenger>;
  declare segment?: NonAttribute<BookingSegment>;
}

export function initTicketModel(sequelize: Sequelize): typeof Ticket {
  Ticket.init(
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
      ticketNumber: { type: DataTypes.CHAR(13), allowNull: false, unique: true, field: 'ticket_number' },
      status: { type: DataTypes.STRING(20), allowNull: false, defaultValue: TicketStatus.ISSUED },
      issuedAt: { type: DataTypes.DATE(3), allowNull: false, defaultValue: DataTypes.NOW, field: 'issued_at' },
    },
    {
      sequelize,
      tableName: 'tickets',
      timestamps: false,
      underscored: true,
    },
  );
  return Ticket;
}
