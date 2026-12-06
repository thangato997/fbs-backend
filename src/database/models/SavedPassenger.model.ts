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
import { encryptedDocumentNumberColumn } from '../crypto.js';
import type { User } from './User.model.js';

export enum PassengerGender {
  MALE = 'MALE',
  FEMALE = 'FEMALE',
  OTHER = 'OTHER',
}

export enum DocumentType {
  CCCD = 'CCCD',
  PASSPORT = 'PASSPORT',
  BIRTH_CERT = 'BIRTH_CERT',
}

export class SavedPassenger extends Model<
  InferAttributes<SavedPassenger>,
  InferCreationAttributes<SavedPassenger>
> {
  declare id: CreationOptional<number>;
  declare userId: ForeignKey<User['id']>;
  declare title: string;
  declare lastName: string;
  declare firstName: string;
  declare gender: PassengerGender;
  declare dob: string;
  declare nationality: CreationOptional<string>;
  declare documentType: CreationOptional<DocumentType>;
  declare documentNumber: CreationOptional<string | null>;
  declare passportExpiry: CreationOptional<string | null>;
  declare loyaltyCardNumber: CreationOptional<string | null>;
  declare createdAt: CreationOptional<Date>;

  declare user?: NonAttribute<User>;
}

export function initSavedPassengerModel(sequelize: Sequelize): typeof SavedPassenger {
  SavedPassenger.init(
    {
      id: { type: DataTypes.BIGINT.UNSIGNED, autoIncrement: true, primaryKey: true },
      userId: { type: DataTypes.BIGINT.UNSIGNED, allowNull: false, field: 'user_id' },
      title: { type: DataTypes.STRING(10), allowNull: false },
      lastName: { type: DataTypes.STRING(50), allowNull: false, field: 'last_name' },
      firstName: { type: DataTypes.STRING(50), allowNull: false, field: 'first_name' },
      gender: { type: DataTypes.STRING(10), allowNull: false },
      dob: { type: DataTypes.DATEONLY, allowNull: false },
      nationality: { type: DataTypes.CHAR(2), allowNull: false, defaultValue: 'VN' },
      documentType: {
        type: DataTypes.STRING(20),
        allowNull: false,
        defaultValue: DocumentType.PASSPORT,
        field: 'document_type',
      },
      documentNumber: {
        type: DataTypes.STRING(255),
        allowNull: true,
        ...encryptedDocumentNumberColumn('document_number'),
      },
      passportExpiry: { type: DataTypes.DATEONLY, allowNull: true, field: 'passport_expiry' },
      loyaltyCardNumber: { type: DataTypes.STRING(40), allowNull: true, field: 'loyalty_card_number' },
      createdAt: { type: DataTypes.DATE(3), allowNull: false, defaultValue: DataTypes.NOW, field: 'created_at' },
    },
    {
      sequelize,
      tableName: 'saved_passengers',
      timestamps: false,
      underscored: true,
    },
  );
  return SavedPassenger;
}
