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

export class AuditLog extends Model<InferAttributes<AuditLog>, InferCreationAttributes<AuditLog>> {
  declare id: CreationOptional<number>;
  declare userId: CreationOptional<ForeignKey<User['id']> | null>;
  declare action: string;
  declare entityName: string;
  declare entityId: number;
  declare oldValues: CreationOptional<Record<string, unknown> | null>;
  declare newValues: CreationOptional<Record<string, unknown> | null>;
  declare ipAddress: CreationOptional<string | null>;
  declare createdAt: CreationOptional<Date>;

  declare user?: NonAttribute<User | null>;
}

export function initAuditLogModel(sequelize: Sequelize): typeof AuditLog {
  AuditLog.init(
    {
      id: { type: DataTypes.BIGINT.UNSIGNED, autoIncrement: true, primaryKey: true },
      userId: { type: DataTypes.BIGINT.UNSIGNED, allowNull: true, field: 'user_id' },
      action: { type: DataTypes.STRING(60), allowNull: false },
      entityName: { type: DataTypes.STRING(60), allowNull: false, field: 'entity_name' },
      entityId: { type: DataTypes.BIGINT.UNSIGNED, allowNull: false, field: 'entity_id' },
      oldValues: { type: DataTypes.JSON, allowNull: true, field: 'old_values' },
      newValues: { type: DataTypes.JSON, allowNull: true, field: 'new_values' },
      ipAddress: { type: DataTypes.STRING(45), allowNull: true, field: 'ip_address' },
      createdAt: { type: DataTypes.DATE(3), allowNull: false, defaultValue: DataTypes.NOW, field: 'created_at' },
    },
    {
      sequelize,
      tableName: 'audit_logs',
      timestamps: false,
      underscored: true,
    },
  );
  return AuditLog;
}
