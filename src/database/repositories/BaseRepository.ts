import type {
  Attributes,
  CreationAttributes,
  FindOptions,
  Model,
  ModelStatic,
  Transaction,
  WhereOptions,
} from 'sequelize';

export interface QueryOptions {
  transaction?: Transaction;
  lock?: FindOptions['lock'];
}

export class BaseRepository<T extends Model> {
  constructor(protected readonly model: ModelStatic<T>) {}

  async findById(id: number, options?: FindOptions<Attributes<T>>): Promise<T | null> {
    return this.model.findByPk(id, options);
  }

  async findOne(
    where: WhereOptions<Attributes<T>>,
    options?: Omit<FindOptions<Attributes<T>>, 'where'>,
  ): Promise<T | null> {
    return this.model.findOne({ ...options, where });
  }

  async findAll(options?: FindOptions<Attributes<T>>): Promise<T[]> {
    return this.model.findAll(options);
  }

  async create(data: CreationAttributes<T>, options?: QueryOptions): Promise<T> {
    return this.model.create(data, options);
  }

  async bulkCreate(data: CreationAttributes<T>[], options?: QueryOptions): Promise<T[]> {
    return this.model.bulkCreate(data, options);
  }

  async updateWhere(
    values: Partial<Attributes<T>>,
    where: WhereOptions<Attributes<T>>,
    options?: QueryOptions,
  ): Promise<number> {
    const [affectedCount] = await this.model.update(values, {
      where,
      transaction: options?.transaction,
    });
    return affectedCount;
  }

  async deleteWhere(
    where: WhereOptions<Attributes<T>>,
    options?: QueryOptions,
  ): Promise<number> {
    return this.model.destroy({
      where,
      transaction: options?.transaction,
    });
  }

  async count(options?: FindOptions<Attributes<T>>): Promise<number> {
    return this.model.count(options);
  }
}
