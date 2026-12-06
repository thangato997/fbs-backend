import { Op } from 'sequelize';
import {
  AuthToken,
  type AuthTokenType,
  SavedPassenger,
  User,
} from '../models/index.js';
import { BaseRepository, type QueryOptions } from './BaseRepository.js';

export class UserRepository extends BaseRepository<User> {
  constructor() {
    super(User);
  }

  async findByEmail(email: string, options?: QueryOptions): Promise<User | null> {
    return this.findOne({ email }, options);
  }

  async findByPhone(phone: string, options?: QueryOptions): Promise<User | null> {
    return this.findOne({ phone }, options);
  }
}

export class SavedPassengerRepository extends BaseRepository<SavedPassenger> {
  constructor() {
    super(SavedPassenger);
  }

  async findByUserId(userId: number, options?: QueryOptions): Promise<SavedPassenger[]> {
    return this.findAll({
      ...options,
      where: { userId },
      order: [['id', 'ASC']],
    });
  }
}

export class AuthTokenRepository extends BaseRepository<AuthToken> {
  constructor() {
    super(AuthToken);
  }

  async findActiveToken(
    tokenHash: string,
    tokenType: AuthTokenType,
    options?: QueryOptions,
  ): Promise<AuthToken | null> {
    return this.findOne(
      {
        tokenHash,
        tokenType,
        usedAt: { [Op.is]: null },
        revokedAt: { [Op.is]: null },
        expiresAt: { [Op.gt]: new Date() },
      },
      options,
    );
  }

  async findActiveByUserAndType(
    userId: number,
    tokenType: AuthTokenType,
    options?: QueryOptions,
  ): Promise<AuthToken[]> {
    return this.findAll({
      ...options,
      where: {
        userId,
        tokenType,
        usedAt: { [Op.is]: null },
        revokedAt: { [Op.is]: null },
        expiresAt: { [Op.gt]: new Date() },
      },
      order: [['createdAt', 'DESC']],
    });
  }

  async revokeAllForUser(
    userId: number,
    tokenType: AuthTokenType,
    options?: QueryOptions,
  ): Promise<number> {
    return this.updateWhere(
      { revokedAt: new Date() },
      { userId, tokenType, revokedAt: { [Op.is]: null } },
      options,
    );
  }
}

export const userRepository = new UserRepository();
export const savedPassengerRepository = new SavedPassengerRepository();
export const authTokenRepository = new AuthTokenRepository();
