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
import type { Aircraft } from './Aircraft.model.js';
import type { Airline } from './Airline.model.js';
import type { Airport } from './Airport.model.js';
import type { BookingSegment } from './BookingSegment.model.js';
import type { FlightFareClass } from './FlightFareClass.model.js';
import type { SeatInventory } from './SeatInventory.model.js';

export enum FlightStatus {
  ON_TIME = 'ON_TIME',
  DELAYED = 'DELAYED',
  CANCELLED = 'CANCELLED',
  DEPARTED = 'DEPARTED',
}

export class Flight extends Model<InferAttributes<Flight>, InferCreationAttributes<Flight>> {
  declare id: CreationOptional<number>;
  declare flightNumber: string;
  declare airlineId: ForeignKey<Airline['id']>;
  declare aircraftId: ForeignKey<Aircraft['id']>;
  declare departureAirportId: ForeignKey<Airport['id']>;
  declare arrivalAirportId: ForeignKey<Airport['id']>;
  declare departureTerminal: CreationOptional<string | null>;
  declare arrivalTerminal: CreationOptional<string | null>;
  declare departureTime: Date;
  declare arrivalTime: Date;
  declare serviceDate: string;
  declare schedulePattern: CreationOptional<string>;
  declare status: CreationOptional<FlightStatus>;
  declare delayMinutes: CreationOptional<number>;
  declare createdAt: CreationOptional<Date>;
  declare updatedAt: CreationOptional<Date>;

  declare airline?: NonAttribute<Airline>;
  declare aircraft?: NonAttribute<Aircraft>;
  declare departureAirport?: NonAttribute<Airport>;
  declare arrivalAirport?: NonAttribute<Airport>;
  declare fareClasses?: NonAttribute<FlightFareClass[]>;
  declare seatInventories?: NonAttribute<SeatInventory[]>;
  declare bookingSegments?: NonAttribute<BookingSegment[]>;
}

export function initFlightModel(sequelize: Sequelize): typeof Flight {
  Flight.init(
    {
      id: { type: DataTypes.BIGINT.UNSIGNED, autoIncrement: true, primaryKey: true },
      flightNumber: { type: DataTypes.STRING(15), allowNull: false, field: 'flight_number' },
      airlineId: { type: DataTypes.BIGINT.UNSIGNED, allowNull: false, field: 'airline_id' },
      aircraftId: { type: DataTypes.BIGINT.UNSIGNED, allowNull: false, field: 'aircraft_id' },
      departureAirportId: { type: DataTypes.BIGINT.UNSIGNED, allowNull: false, field: 'departure_airport_id' },
      arrivalAirportId: { type: DataTypes.BIGINT.UNSIGNED, allowNull: false, field: 'arrival_airport_id' },
      departureTerminal: { type: DataTypes.STRING(10), allowNull: true, field: 'departure_terminal' },
      arrivalTerminal: { type: DataTypes.STRING(10), allowNull: true, field: 'arrival_terminal' },
      departureTime: { type: DataTypes.DATE(3), allowNull: false, field: 'departure_time' },
      arrivalTime: { type: DataTypes.DATE(3), allowNull: false, field: 'arrival_time' },
      serviceDate: { type: DataTypes.CHAR(10), allowNull: false, field: 'service_date' },
      schedulePattern: {
        type: DataTypes.STRING(40),
        allowNull: false,
        defaultValue: 'Chuyến lẻ',
        field: 'schedule_pattern',
      },
      status: { type: DataTypes.STRING(20), allowNull: false, defaultValue: FlightStatus.ON_TIME },
      delayMinutes: { type: DataTypes.INTEGER, allowNull: false, defaultValue: 0, field: 'delay_minutes' },
      createdAt: { type: DataTypes.DATE(3), allowNull: false, field: 'created_at' },
      updatedAt: { type: DataTypes.DATE(3), allowNull: false, field: 'updated_at' },
    },
    {
      sequelize,
      tableName: 'flights',
      timestamps: true,
      underscored: true,
    },
  );
  return Flight;
}
