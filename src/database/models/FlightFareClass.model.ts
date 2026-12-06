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
import type { BookingSegment } from './BookingSegment.model.js';
import type { Flight } from './Flight.model.js';

export enum CabinClass {
  ECONOMY = 'ECONOMY',
  PREMIUM_ECONOMY = 'PREMIUM_ECONOMY',
  BUSINESS = 'BUSINESS',
  FIRST = 'FIRST',
}

export class FlightFareClass extends Model<
  InferAttributes<FlightFareClass>,
  InferCreationAttributes<FlightFareClass>
> {
  declare id: CreationOptional<number>;
  declare flightId: ForeignKey<Flight['id']>;
  declare cabinClass: CabinClass;
  declare classCode: string;
  declare fareFamilyName: string;
  declare isPopular: CreationOptional<boolean>;
  declare baseFare: string;
  declare taxAmount: CreationOptional<string>;
  declare surcharge: CreationOptional<string>;
  declare carryOnKg: CreationOptional<number>;
  declare checkedBaggageKg: CreationOptional<number>;
  declare seatSelectionFree: CreationOptional<boolean>;
  declare refundable: CreationOptional<boolean>;
  declare exchangeable: CreationOptional<boolean>;
  declare refundFee: CreationOptional<string>;
  declare exchangeFee: CreationOptional<string>;
  declare seatsCapacity: number;
  declare seatsAvailable: number;
  declare version: CreationOptional<number>;

  declare flight?: NonAttribute<Flight>;
  declare bookingSegments?: NonAttribute<BookingSegment[]>;
}

export function initFlightFareClassModel(sequelize: Sequelize): typeof FlightFareClass {
  FlightFareClass.init(
    {
      id: { type: DataTypes.BIGINT.UNSIGNED, autoIncrement: true, primaryKey: true },
      flightId: { type: DataTypes.BIGINT.UNSIGNED, allowNull: false, field: 'flight_id' },
      cabinClass: { type: DataTypes.STRING(20), allowNull: false, field: 'cabin_class' },
      classCode: { type: DataTypes.STRING(20), allowNull: false, field: 'class_code' },
      fareFamilyName: { type: DataTypes.STRING(80), allowNull: false, field: 'fare_family_name' },
      isPopular: { type: DataTypes.BOOLEAN, allowNull: false, defaultValue: false, field: 'is_popular' },
      baseFare: { type: DataTypes.DECIMAL(15, 2), allowNull: false, field: 'base_fare' },
      taxAmount: { type: DataTypes.DECIMAL(15, 2), allowNull: false, defaultValue: '0.00', field: 'tax_amount' },
      surcharge: { type: DataTypes.DECIMAL(15, 2), allowNull: false, defaultValue: '0.00' },
      carryOnKg: { type: DataTypes.INTEGER, allowNull: false, defaultValue: 7, field: 'carry_on_kg' },
      checkedBaggageKg: { type: DataTypes.INTEGER, allowNull: false, defaultValue: 0, field: 'checked_baggage_kg' },
      seatSelectionFree: {
        type: DataTypes.BOOLEAN,
        allowNull: false,
        defaultValue: false,
        field: 'seat_selection_free',
      },
      refundable: { type: DataTypes.BOOLEAN, allowNull: false, defaultValue: false },
      exchangeable: { type: DataTypes.BOOLEAN, allowNull: false, defaultValue: true },
      refundFee: { type: DataTypes.DECIMAL(15, 2), allowNull: false, defaultValue: '0.00', field: 'refund_fee' },
      exchangeFee: { type: DataTypes.DECIMAL(15, 2), allowNull: false, defaultValue: '0.00', field: 'exchange_fee' },
      seatsCapacity: { type: DataTypes.INTEGER, allowNull: false, field: 'seats_capacity' },
      seatsAvailable: { type: DataTypes.INTEGER, allowNull: false, field: 'seats_available' },
      version: { type: DataTypes.BIGINT, allowNull: false, defaultValue: 0 },
    },
    {
      sequelize,
      tableName: 'flight_fare_classes',
      timestamps: false,
      underscored: true,
      version: 'version',
    },
  );
  return FlightFareClass;
}
