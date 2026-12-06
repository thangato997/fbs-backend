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
import type { Airline } from './Airline.model.js';
import type { Flight } from './Flight.model.js';

export class Aircraft extends Model<InferAttributes<Aircraft>, InferCreationAttributes<Aircraft>> {
  declare id: CreationOptional<number>;
  declare airlineId: ForeignKey<Airline['id']>;
  declare modelName: string;
  declare seatCapacity: number;
  declare seatMapConfig: Record<string, unknown>;

  declare airline?: NonAttribute<Airline>;
  declare flights?: NonAttribute<Flight[]>;
}

export function initAircraftModel(sequelize: Sequelize): typeof Aircraft {
  Aircraft.init(
    {
      id: { type: DataTypes.BIGINT.UNSIGNED, autoIncrement: true, primaryKey: true },
      airlineId: { type: DataTypes.BIGINT.UNSIGNED, allowNull: false, field: 'airline_id' },
      modelName: { type: DataTypes.STRING(80), allowNull: false, field: 'model_name' },
      seatCapacity: { type: DataTypes.INTEGER, allowNull: false, field: 'seat_capacity' },
      seatMapConfig: { type: DataTypes.JSON, allowNull: false, field: 'seat_map_config' },
    },
    {
      sequelize,
      tableName: 'aircrafts',
      timestamps: false,
      underscored: true,
    },
  );
  return Aircraft;
}
