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
import type { Flight } from './Flight.model.js';

export enum SeatType {
  STANDARD = 'STANDARD',
  EXTRA_LEGROOM = 'EXTRA_LEGROOM',
  EXIT_ROW = 'EXIT_ROW',
  FRONT = 'FRONT',
}

export enum SeatStatus {
  AVAILABLE = 'AVAILABLE',
  LOCKED = 'LOCKED',
  BOOKED = 'BOOKED',
  BLOCKED = 'BLOCKED',
}

export class SeatInventory extends Model<
  InferAttributes<SeatInventory>,
  InferCreationAttributes<SeatInventory>
> {
  declare id: CreationOptional<number>;
  declare flightId: ForeignKey<Flight['id']>;
  declare seatNumber: string;
  declare cabinClass: string;
  declare seatType: CreationOptional<SeatType>;
  declare extraFee: CreationOptional<string>;
  declare status: CreationOptional<SeatStatus>;
  declare version: CreationOptional<number>;

  declare flight?: NonAttribute<Flight>;
}

export function initSeatInventoryModel(sequelize: Sequelize): typeof SeatInventory {
  SeatInventory.init(
    {
      id: { type: DataTypes.BIGINT.UNSIGNED, autoIncrement: true, primaryKey: true },
      flightId: { type: DataTypes.BIGINT.UNSIGNED, allowNull: false, field: 'flight_id' },
      seatNumber: { type: DataTypes.STRING(5), allowNull: false, field: 'seat_number' },
      cabinClass: { type: DataTypes.STRING(20), allowNull: false, field: 'cabin_class' },
      seatType: {
        type: DataTypes.STRING(20),
        allowNull: false,
        defaultValue: SeatType.STANDARD,
        field: 'seat_type',
      },
      extraFee: {
        type: DataTypes.DECIMAL(15, 2),
        allowNull: false,
        defaultValue: '0.00',
        field: 'extra_fee',
      },
      status: {
        type: DataTypes.STRING(20),
        allowNull: false,
        defaultValue: SeatStatus.AVAILABLE,
      },
      version: { type: DataTypes.BIGINT, allowNull: false, defaultValue: 0 },
    },
    {
      sequelize,
      tableName: 'seat_inventories',
      timestamps: false,
      underscored: true,
      version: 'version',
      indexes: [
        { unique: true, name: 'uq_flight_seat', fields: ['flight_id', 'seat_number'] },
        { name: 'idx_seat_inv_flight_status', fields: ['flight_id', 'status'] },
      ],
    },
  );
  return SeatInventory;
}
