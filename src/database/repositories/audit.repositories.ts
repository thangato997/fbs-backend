import type { CreationAttributes, FindOptions } from 'sequelize';
import { AuditLog } from '../models/index.js';
import type { QueryOptions } from './BaseRepository.js';

/**
 * Append-only repository for immutable audit_logs (NFR-03).
 * Intentionally omits update and delete methods.
 */
export class AuditLogRepository {
  async append(
    data: CreationAttributes<AuditLog>,
    options?: QueryOptions,
  ): Promise<AuditLog> {
    return AuditLog.create(data, options);
  }

  async findByEntity(
    entityName: string,
    entityId: number,
    options?: Omit<FindOptions<AuditLog>, 'where'>,
  ): Promise<AuditLog[]> {
    return AuditLog.findAll({
      ...options,
      where: { entityName, entityId },
      order: [['createdAt', 'DESC']],
    });
  }
}

export const auditLogRepository = new AuditLogRepository();
