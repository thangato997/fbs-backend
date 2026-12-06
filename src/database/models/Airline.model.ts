import {
  type CreationOptional,
  DataTypes,
  type InferAttributes,
  type InferCreationAttributes,
  Model,
  type NonAttribute,
  type Sequelize,
} from 'sequelize';
import type { Aircraft } from './Aircraft.model.js';
import type { Flight } from './Flight.model.js';

export class Airline extends Model<InferAttributes<Airline>, InferCreationAttributes<Airline>> {
  declare id: CreationOptional<number>;
  declare codeIata: string;
  declare name: string;
  declare logoUrl: CreationOptional<string | null>;
  declare isActive: CreationOptional<boolean>;

  declare aircrafts?: NonAttribute<Aircraft[]>;
  declare flights?: NonAttribute<Flight[]>;
}

export function initAirlineModel(sequelize: Sequelize): typeof Airline {
  Airline.init(
    {
      id: { type: DataTypes.BIGINT.UNSIGNED, autoIncrement: true, primaryKey: true },
      codeIata: { type: DataTypes.CHAR(2), allowNull: false, unique: true, field: 'code_iata' },
      name: { type: DataTypes.STRING(120), allowNull: false },
      logoUrl: { type: DataTypes.STRING(255), allowNull: true, field: 'logo_url' },
      isActive: { type: DataTypes.BOOLEAN, allowNull: false, defaultValue: true, field: 'is_active' },
    },
    {
      sequelize,
      tableName: 'airlines',
      timestamps: false,
      underscored: true,
    },
  );
  return Airline;
}
