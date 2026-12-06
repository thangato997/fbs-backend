import {
  type CreationOptional,
  DataTypes,
  type InferAttributes,
  type InferCreationAttributes,
  Model,
  type NonAttribute,
  type Sequelize,
} from 'sequelize';
import type { Booking } from './Booking.model.js';

export enum DiscountType {
  FIXED = 'FIXED',
  PERCENT = 'PERCENT',
}

export class Promotion extends Model<
  InferAttributes<Promotion>,
  InferCreationAttributes<Promotion>
> {
  declare id: CreationOptional<number>;
  declare code: string;
  declare discountType: DiscountType;
  declare discountValue: string;
  declare minOrderValue: CreationOptional<string>;
  declare maxDiscount: CreationOptional<string | null>;
  declare usageLimit: number;
  declare usedCount: CreationOptional<number>;
  declare startDate: Date;
  declare endDate: Date;
  declare isActive: CreationOptional<boolean>;

  declare bookings?: NonAttribute<Booking[]>;
}

export function initPromotionModel(sequelize: Sequelize): typeof Promotion {
  Promotion.init(
    {
      id: { type: DataTypes.BIGINT.UNSIGNED, autoIncrement: true, primaryKey: true },
      code: { type: DataTypes.STRING(40), allowNull: false, unique: true },
      discountType: { type: DataTypes.STRING(20), allowNull: false, field: 'discount_type' },
      discountValue: { type: DataTypes.DECIMAL(15, 2), allowNull: false, field: 'discount_value' },
      minOrderValue: {
        type: DataTypes.DECIMAL(15, 2),
        allowNull: false,
        defaultValue: '0.00',
        field: 'min_order_value',
      },
      maxDiscount: { type: DataTypes.DECIMAL(15, 2), allowNull: true, field: 'max_discount' },
      usageLimit: { type: DataTypes.INTEGER, allowNull: false, field: 'usage_limit' },
      usedCount: { type: DataTypes.INTEGER, allowNull: false, defaultValue: 0, field: 'used_count' },
      startDate: { type: DataTypes.DATE(3), allowNull: false, field: 'start_date' },
      endDate: { type: DataTypes.DATE(3), allowNull: false, field: 'end_date' },
      isActive: { type: DataTypes.BOOLEAN, allowNull: false, defaultValue: true, field: 'is_active' },
    },
    {
      sequelize,
      tableName: 'promotions',
      timestamps: false,
      underscored: true,
    },
  );
  return Promotion;
}
