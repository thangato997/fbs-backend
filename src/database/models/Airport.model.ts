import {
  type CreationOptional,
  DataTypes,
  type InferAttributes,
  type InferCreationAttributes,
  Model,
  type NonAttribute,
  type Sequelize,
} from 'sequelize';
import type { Flight } from './Flight.model.js';

export class Airport extends Model<InferAttributes<Airport>, InferCreationAttributes<Airport>> {
  declare id: CreationOptional<number>;
  declare codeIata: string;
  declare cityName: string;
  declare airportName: string;
  declare countryCode: string;
  declare timezone: string;

  declare departingFlights?: NonAttribute<Flight[]>;
  declare arrivingFlights?: NonAttribute<Flight[]>;
}

export function initAirportModel(sequelize: Sequelize): typeof Airport {
  Airport.init(
    {
      id: { type: DataTypes.BIGINT.UNSIGNED, autoIncrement: true, primaryKey: true },
      codeIata: { type: DataTypes.CHAR(3), allowNull: false, unique: true, field: 'code_iata' },
      cityName: { type: DataTypes.STRING(100), allowNull: false, field: 'city_name' },
      airportName: { type: DataTypes.STRING(150), allowNull: false, field: 'airport_name' },
      countryCode: { type: DataTypes.CHAR(2), allowNull: false, field: 'country_code' },
      timezone: { type: DataTypes.STRING(50), allowNull: false },
    },
    {
      sequelize,
      tableName: 'airports',
      timestamps: false,
      underscored: true,
    },
  );
  return Airport;
}
