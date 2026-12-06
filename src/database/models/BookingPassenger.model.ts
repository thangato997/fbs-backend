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
import { encryptedDocumentNumberColumn } from '../crypto.js';
import type { Booking } from './Booking.model.js';
import type { BookingAncillary } from './BookingAncillary.model.js';
import type { PassengerGender } from './SavedPassenger.model.js';
import type { Ticket } from './Ticket.model.js';

export enum PassengerType {
  ADT = 'ADT',
  CHD = 'CHD',
  INF = 'INF',
}

export class BookingPassenger extends Model<
  InferAttributes<BookingPassenger>,
  InferCreationAttributes<BookingPassenger>
> {
  declare id: CreationOptional<number>;
  declare bookingId: ForeignKey<Booking['id']>;
  declare passengerType: PassengerType;
  declare title: string;
  declare lastName: string;
  declare firstName: string;
  declare dob: string;
  declare gender: PassengerGender;
  declare nationality: CreationOptional<string>;
  declare documentNumber: CreationOptional<string | null>;
  declare passportExpiry: CreationOptional<string | null>;
  declare accompanyingAdtId: CreationOptional<ForeignKey<BookingPassenger['id']> | null>;

  declare booking?: NonAttribute<Booking>;
  declare accompanyingAdt?: NonAttribute<BookingPassenger | null>;
  declare accompaniedInfants?: NonAttribute<BookingPassenger[]>;
  declare tickets?: NonAttribute<Ticket[]>;
  declare ancillaries?: NonAttribute<BookingAncillary[]>;
}

export function initBookingPassengerModel(sequelize: Sequelize): typeof BookingPassenger {
  BookingPassenger.init(
    {
      id: { type: DataTypes.BIGINT.UNSIGNED, autoIncrement: true, primaryKey: true },
      bookingId: { type: DataTypes.BIGINT.UNSIGNED, allowNull: false, field: 'booking_id' },
      passengerType: { type: DataTypes.STRING(10), allowNull: false, field: 'passenger_type' },
      title: { type: DataTypes.STRING(10), allowNull: false },
      lastName: { type: DataTypes.STRING(50), allowNull: false, field: 'last_name' },
      firstName: { type: DataTypes.STRING(50), allowNull: false, field: 'first_name' },
      dob: { type: DataTypes.DATEONLY, allowNull: false },
      gender: { type: DataTypes.STRING(10), allowNull: false },
      nationality: { type: DataTypes.CHAR(2), allowNull: false, defaultValue: 'VN' },
      documentNumber: {
        type: DataTypes.STRING(255),
        allowNull: true,
        ...encryptedDocumentNumberColumn('document_number'),
      },
      passportExpiry: { type: DataTypes.DATEONLY, allowNull: true, field: 'passport_expiry' },
      accompanyingAdtId: {
        type: DataTypes.BIGINT.UNSIGNED,
        allowNull: true,
        field: 'accompanying_adt_id',
      },
    },
    {
      sequelize,
      tableName: 'booking_passengers',
      timestamps: false,
      underscored: true,
    },
  );
  return BookingPassenger;
}
