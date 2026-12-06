import {
  type CreationOptional,
  DataTypes,
  type InferAttributes,
  type InferCreationAttributes,
  Model,
  type NonAttribute,
  type Sequelize,
} from 'sequelize';
import type { AuthToken } from './AuthToken.model.js';
import type { Booking } from './Booking.model.js';
import type { SavedPassenger } from './SavedPassenger.model.js';

export enum UserRole {
  MEMBER = 'MEMBER',
  CS_STAFF = 'CS_STAFF',
  OPS_ADMIN = 'OPS_ADMIN',
  SUPER_ADMIN = 'SUPER_ADMIN',
}

export enum UserStatus {
  PENDING_VERIFY = 'PENDING_VERIFY',
  ACTIVE = 'ACTIVE',
  LOCKED = 'LOCKED',
  DISABLED = 'DISABLED',
}

export class User extends Model<InferAttributes<User>, InferCreationAttributes<User>> {
  declare id: CreationOptional<number>;
  declare email: string;
  declare phone: CreationOptional<string | null>;
  declare passwordHash: string;
  declare fullName: string;
  declare role: CreationOptional<UserRole>;
  declare status: CreationOptional<UserStatus>;
  declare failedAttempts: CreationOptional<number>;
  declare lockedUntil: CreationOptional<Date | null>;
  declare loyaltyPoints: CreationOptional<number>;
  declare createdAt: CreationOptional<Date>;
  declare updatedAt: CreationOptional<Date>;

  declare savedPassengers?: NonAttribute<SavedPassenger[]>;
  declare authTokens?: NonAttribute<AuthToken[]>;
  declare bookings?: NonAttribute<Booking[]>;
}

export function initUserModel(sequelize: Sequelize): typeof User {
  User.init(
    {
      id: { type: DataTypes.BIGINT.UNSIGNED, autoIncrement: true, primaryKey: true },
      email: { type: DataTypes.STRING(120), allowNull: false, unique: true },
      phone: { type: DataTypes.STRING(20), allowNull: true, unique: true },
      passwordHash: { type: DataTypes.STRING(255), allowNull: false, field: 'password_hash' },
      fullName: { type: DataTypes.STRING(120), allowNull: false, field: 'full_name' },
      role: { type: DataTypes.STRING(30), allowNull: false, defaultValue: UserRole.MEMBER },
      status: { type: DataTypes.STRING(20), allowNull: false, defaultValue: UserStatus.PENDING_VERIFY },
      failedAttempts: { type: DataTypes.INTEGER, allowNull: false, defaultValue: 0, field: 'failed_attempts' },
      lockedUntil: { type: DataTypes.DATE(3), allowNull: true, field: 'locked_until' },
      loyaltyPoints: { type: DataTypes.INTEGER, allowNull: false, defaultValue: 0, field: 'loyalty_points' },
      createdAt: { type: DataTypes.DATE(3), allowNull: false, field: 'created_at' },
      updatedAt: { type: DataTypes.DATE(3), allowNull: false, field: 'updated_at' },
    },
    {
      sequelize,
      tableName: 'users',
      timestamps: true,
      underscored: true,
    },
  );
  return User;
}
