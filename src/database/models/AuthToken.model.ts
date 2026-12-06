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
import type { User } from './User.model.js';

export enum AuthTokenType {
  OTP_VERIFY = 'OTP_VERIFY',
  RESET_PASSWORD = 'RESET_PASSWORD',
  REFRESH = 'REFRESH',
}

export class AuthToken extends Model<
  InferAttributes<AuthToken>,
  InferCreationAttributes<AuthToken>
> {
  declare id: CreationOptional<number>;
  declare userId: ForeignKey<User['id']>;
  declare tokenType: AuthTokenType;
  declare tokenHash: string;
  declare expiresAt: Date;
  declare usedAt: CreationOptional<Date | null>;
  declare revokedAt: CreationOptional<Date | null>;
  declare createdAt: CreationOptional<Date>;

  declare user?: NonAttribute<User>;
}

export function initAuthTokenModel(sequelize: Sequelize): typeof AuthToken {
  AuthToken.init(
    {
      id: { type: DataTypes.BIGINT.UNSIGNED, autoIncrement: true, primaryKey: true },
      userId: { type: DataTypes.BIGINT.UNSIGNED, allowNull: false, field: 'user_id' },
      tokenType: { type: DataTypes.STRING(30), allowNull: false, field: 'token_type' },
      tokenHash: { type: DataTypes.STRING(255), allowNull: false, field: 'token_hash' },
      expiresAt: { type: DataTypes.DATE(3), allowNull: false, field: 'expires_at' },
      usedAt: { type: DataTypes.DATE(3), allowNull: true, field: 'used_at' },
      revokedAt: { type: DataTypes.DATE(3), allowNull: true, field: 'revoked_at' },
      createdAt: { type: DataTypes.DATE(3), allowNull: false, defaultValue: DataTypes.NOW, field: 'created_at' },
    },
    {
      sequelize,
      tableName: 'auth_tokens',
      timestamps: false,
      underscored: true,
    },
  );
  return AuthToken;
}
