import {
  type Attributes,
  literal,
  Op,
  QueryTypes,
  type Transaction,
  type WhereOptions,
} from 'sequelize';
import {
  Aircraft,
  Airline,
  Airport,
  type CabinClass,
  Flight,
  FlightFareClass,
  FlightStatus,
  SeatInventory,
  SeatStatus,
} from '../models/index.js';
import { BaseRepository, type QueryOptions } from './BaseRepository.js';

export class AirlineRepository extends BaseRepository<Airline> {
  constructor() {
    super(Airline);
  }

  async findByCodeIata(codeIata: string, options?: QueryOptions): Promise<Airline | null> {
    return this.findOne({ codeIata }, options);
  }
}

interface AirportKeywordAlias {
  codeIata: string;
  cityName: string;
}

function normalizeAirportKeyword(keyword: string): string {
  return keyword.trim().toLowerCase().replace(/\s+/g, ' ');
}

const AIRPORT_KEYWORD_ALIASES = new Map<string, AirportKeywordAlias>([
  ['hcm', { codeIata: 'SGN', cityName: 'Hồ Chí Minh' }],
  ['tphcm', { codeIata: 'SGN', cityName: 'Hồ Chí Minh' }],
  ['tp.hcm', { codeIata: 'SGN', cityName: 'Hồ Chí Minh' }],
  ['tp hcm', { codeIata: 'SGN', cityName: 'Hồ Chí Minh' }],
  ['tp. hcm', { codeIata: 'SGN', cityName: 'Hồ Chí Minh' }],
  ['saigon', { codeIata: 'SGN', cityName: 'Hồ Chí Minh' }],
  ['sai gon', { codeIata: 'SGN', cityName: 'Hồ Chí Minh' }],
  ['sài gòn', { codeIata: 'SGN', cityName: 'Hồ Chí Minh' }],
  ['da nang', { codeIata: 'DAD', cityName: 'Đà Nẵng' }],
  ['danang', { codeIata: 'DAD', cityName: 'Đà Nẵng' }],
  ['da lat', { codeIata: 'DLI', cityName: 'Đà Lạt' }],
  ['dalat', { codeIata: 'DLI', cityName: 'Đà Lạt' }],
]);

export class AirportRepository extends BaseRepository<Airport> {
  constructor() {
    super(Airport);
  }

  async findByCodeIata(codeIata: string, options?: QueryOptions): Promise<Airport | null> {
    return this.findOne({ codeIata }, options);
  }

  async findByCodesIata(codesIata: string[], options?: QueryOptions): Promise<Airport[]> {
    const normalized = Array.from(
      new Set(
        codesIata
          .map((code) => code.trim().toUpperCase())
          .filter((code) => /^[A-Z]{3}$/.test(code)),
      ),
    ).slice(0, 10);

    if (normalized.length === 0) {
      return [];
    }

    return this.findAll({
      ...options,
      where: {
        codeIata: { [Op.in]: normalized },
      },
    });
  }

  async searchByKeyword(
    keyword: string,
    limit = 10,
    options?: QueryOptions,
  ): Promise<Airport[]> {
    const normalized = normalizeAirportKeyword(keyword);
    if (normalized.length === 0) {
      return [];
    }
    const trimmed = keyword.trim().replace(/\s+/g, ' ');
    const upperTrimmed = trimmed.toUpperCase();
    const escaped = trimmed.replace(/[\\%_]/g, '\\$&');
    const escapedUpper = upperTrimmed.replace(/[\\%_]/g, '\\$&');
    const clampedLimit = Math.min(Math.max(1, Math.trunc(limit)), 50);

    const orConditions: WhereOptions<Attributes<Airport>>[] = [
      { codeIata: { [Op.like]: `${escapedUpper}%` } },
      { cityName: { [Op.like]: `%${escaped}%` } },
      { airportName: { [Op.like]: `%${escaped}%` } },
    ];

    const alias = AIRPORT_KEYWORD_ALIASES.get(normalized);
    if (alias) {
      orConditions.push(
        { codeIata: alias.codeIata },
        { cityName: { [Op.like]: `%${alias.cityName}%` } },
      );
    }

    const rankExpression = literal(
      `CASE
        WHEN UPPER(code_iata) = :exactIata OR (:aliasIata IS NOT NULL AND UPPER(code_iata) = :aliasIata) THEN 0
        WHEN UPPER(code_iata) LIKE :prefixIata THEN 1
        WHEN city_name LIKE :containsKeyword OR (:aliasCity IS NOT NULL AND city_name LIKE :aliasCity) THEN 2
        WHEN airport_name LIKE :containsKeyword THEN 3
        ELSE 4
      END`,
    );

    return this.findAll({
      ...options,
      where: {
        [Op.or]: orConditions,
      },
      replacements: {
        exactIata: upperTrimmed,
        prefixIata: `${escapedUpper}%`,
        containsKeyword: `%${escaped}%`,
        aliasIata: alias ? alias.codeIata : null,
        aliasCity: alias ? `%${alias.cityName}%` : null,
      },
      limit: clampedLimit,
      order: [
        [rankExpression, 'ASC'],
        ['codeIata', 'ASC'],
      ],
    });
  }
}

export class AircraftRepository extends BaseRepository<Aircraft> {
  constructor() {
    super(Aircraft);
  }
}

export interface SearchDirectFlightsParams {
  departureAirportId: number;
  arrivalAirportId: number;
  departureStartUtc: Date;
  departureEndUtcExclusive: Date;
  cabinClass: CabinClass;
  minSeatsAvailable: number;
  statuses?: FlightStatus[];
}

export class FlightRepository extends BaseRepository<Flight> {
  constructor() {
    super(Flight);
  }

  async searchDirectFlights(
    params: SearchDirectFlightsParams,
    options?: QueryOptions,
  ): Promise<Flight[]> {
    if (!Number.isInteger(params.minSeatsAvailable) || params.minSeatsAvailable < 1) {
      throw new RangeError(
        `minSeatsAvailable must be a positive integer, got: ${params.minSeatsAvailable}`,
      );
    }

    const eligibleStatuses =
      params.statuses && params.statuses.length > 0
        ? params.statuses
        : [FlightStatus.ON_TIME, FlightStatus.DELAYED];

    return this.findAll({
      ...options,
      where: {
        departureAirportId: params.departureAirportId,
        arrivalAirportId: params.arrivalAirportId,
        departureTime: {
          [Op.gte]: params.departureStartUtc,
          [Op.lt]: params.departureEndUtcExclusive,
        },
        status: { [Op.in]: eligibleStatuses },
      },
      include: [
        {
          model: Airline,
          as: 'airline',
          attributes: ['id', 'codeIata', 'name', 'logoUrl'],
          where: { isActive: true },
          required: true,
        },
        {
          model: Aircraft,
          as: 'aircraft',
          attributes: ['id', 'modelName'],
          required: true,
        },
        {
          model: FlightFareClass,
          as: 'fareClasses',
          where: {
            cabinClass: params.cabinClass,
            seatsAvailable: { [Op.gte]: params.minSeatsAvailable },
          },
          required: true,
        },
      ],
      order: [
        ['departureTime', 'ASC'],
        [{ model: FlightFareClass, as: 'fareClasses' }, 'baseFare', 'ASC'],
      ],
    });
  }

  async findWithDetails(id: number, options?: QueryOptions): Promise<Flight | null> {
    return this.findById(id, {
      ...options,
      include: [
        { model: Airline, as: 'airline' },
        { model: Aircraft, as: 'aircraft' },
        { model: Airport, as: 'departureAirport' },
        { model: Airport, as: 'arrivalAirport' },
        { model: FlightFareClass, as: 'fareClasses' },
      ],
    });
  }

  async findForReprice(
    flightIds: number[],
    fareClassIds: number[],
    options?: QueryOptions,
  ): Promise<Flight[]> {
    const uniqueFlightIds = Array.from(new Set(flightIds));
    const uniqueFareClassIds = Array.from(new Set(fareClassIds));
    if (uniqueFlightIds.length === 0) {
      return [];
    }

    return this.findAll({
      ...options,
      attributes: [
        'id',
        'flightNumber',
        'airlineId',
        'aircraftId',
        'departureAirportId',
        'arrivalAirportId',
        'departureTerminal',
        'arrivalTerminal',
        'departureTime',
        'arrivalTime',
        'status',
      ],
      where: {
        id: { [Op.in]: uniqueFlightIds },
      },
      include: [
        {
          model: Airline,
          as: 'airline',
          attributes: ['id', 'codeIata', 'name', 'logoUrl', 'isActive'],
        },
        {
          model: Aircraft,
          as: 'aircraft',
          attributes: ['id', 'modelName', 'seatCapacity'],
        },
        {
          model: Airport,
          as: 'departureAirport',
          attributes: ['id', 'codeIata', 'cityName', 'airportName', 'countryCode', 'timezone'],
        },
        {
          model: Airport,
          as: 'arrivalAirport',
          attributes: ['id', 'codeIata', 'cityName', 'airportName', 'countryCode', 'timezone'],
        },
        {
          model: FlightFareClass,
          as: 'fareClasses',
          attributes: [
            'id',
            'flightId',
            'cabinClass',
            'fareFamilyName',
            'baseFare',
            'taxAmount',
            'surcharge',
            'seatsAvailable',
          ],
          where: {
            id: { [Op.in]: uniqueFareClassIds },
          },
          required: false,
        },
      ],
    });
  }
}

export class FlightFareClassRepository extends BaseRepository<FlightFareClass> {
  constructor() {
    super(FlightFareClass);
  }

  async findByFlightId(flightId: number, options?: QueryOptions): Promise<FlightFareClass[]> {
    return this.findAll({
      ...options,
      where: { flightId },
      order: [['baseFare', 'ASC']],
    });
  }

  /**
   * Atomically decrements `seats_available` with optimistic version check (AGENTS.md §4).
   * Returns true iff exactly 1 row was updated.
   */
  async decrementSeatsAvailable(
    fareClassId: number,
    count: number,
    expectedVersion: number,
    transaction: Transaction,
  ): Promise<boolean> {
    if (!Number.isInteger(count) || count <= 0) {
      throw new RangeError(`Seat decrement count must be a positive integer, got: ${count}`);
    }
    const sequelize = this.model.sequelize;
    if (!sequelize) {
      throw new Error('FlightFareClass model is not bound to a Sequelize instance');
    }

    const [, metadata] = await sequelize.query(
      `UPDATE flight_fare_classes
       SET seats_available = seats_available - :count,
           version = version + 1
       WHERE id = :id
         AND seats_available >= :count
         AND version = :version`,
      {
        replacements: { id: fareClassId, count, version: expectedVersion },
        type: QueryTypes.UPDATE,
        transaction,
      },
    );
    return Number(metadata) === 1;
  }

  /**
   * Atomically releases `seats_available` on booking expiry or cancellation.
   */
  async incrementSeatsAvailable(
    fareClassId: number,
    count: number,
    transaction: Transaction,
  ): Promise<boolean> {
    if (!Number.isInteger(count) || count <= 0) {
      throw new RangeError(`Seat increment count must be a positive integer, got: ${count}`);
    }
    const sequelize = this.model.sequelize;
    if (!sequelize) {
      throw new Error('FlightFareClass model is not bound to a Sequelize instance');
    }

    const [, metadata] = await sequelize.query(
      `UPDATE flight_fare_classes
       SET seats_available = LEAST(seats_capacity, seats_available + :count),
           version = version + 1
       WHERE id = :id`,
      {
        replacements: { id: fareClassId, count },
        type: QueryTypes.UPDATE,
        transaction,
      },
    );
    return Number(metadata) === 1;
  }
}

export class SeatInventoryRepository extends BaseRepository<SeatInventory> {
  constructor() {
    super(SeatInventory);
  }

  async findByFlightAndSeat(
    flightId: number,
    seatNumber: string,
    options?: QueryOptions,
  ): Promise<SeatInventory | null> {
    return this.findOne({ flightId, seatNumber }, options);
  }

  async findAvailableByFlight(
    flightId: number,
    options?: QueryOptions,
  ): Promise<SeatInventory[]> {
    return this.findAll({
      ...options,
      where: { flightId, status: SeatStatus.AVAILABLE },
      order: [['seatNumber', 'ASC']],
    });
  }

  /**
   * Updates seat status using `instance.save()` so Sequelize `version` optimistic locking
   * throws `OptimisticLockError` on concurrent seat contention.
   */
  async updateStatusOptimistic(
    seat: SeatInventory,
    nextStatus: SeatStatus,
    transaction: Transaction,
  ): Promise<SeatInventory> {
    seat.status = nextStatus;
    return seat.save({ transaction });
  }

  async findByFlightSeatPairs(
    pairs: Array<{ flightId: number; seatNumber: string }>,
    options?: QueryOptions,
  ): Promise<SeatInventory[]> {
    const uniquePairs = Array.from(
      new Map(pairs.map((pair) => [`${pair.flightId}:${pair.seatNumber}`, pair])).values(),
    );
    if (uniquePairs.length === 0) {
      return [];
    }

    return this.findAll({
      ...options,
      where: {
        [Op.or]: uniquePairs.map((pair) => ({
          flightId: pair.flightId,
          seatNumber: pair.seatNumber,
        })),
      },
      order: [['id', 'ASC']],
    });
  }

  /**
   * Atomically releases a held seat (`LOCKED -> AVAILABLE`) and bumps the optimistic version.
   * Returns true iff exactly one LOCKED row was updated.
   */
  async releaseLockedSeat(seatInventoryId: number, transaction: Transaction): Promise<boolean> {
    const sequelize = this.model.sequelize;
    if (!sequelize) {
      throw new Error('SeatInventory model is not bound to a Sequelize instance');
    }

    const [, metadata] = await sequelize.query(
      `UPDATE seat_inventories
       SET status = :availableStatus,
           version = version + 1
       WHERE id = :id
         AND status = :lockedStatus`,
      {
        replacements: {
          id: seatInventoryId,
          availableStatus: SeatStatus.AVAILABLE,
          lockedStatus: SeatStatus.LOCKED,
        },
        type: QueryTypes.UPDATE,
        transaction,
      },
    );
    return Number(metadata) === 1;
  }
}

export const airlineRepository = new AirlineRepository();
export const airportRepository = new AirportRepository();
export const aircraftRepository = new AircraftRepository();
export const flightRepository = new FlightRepository();
export const flightFareClassRepository = new FlightFareClassRepository();
export const seatInventoryRepository = new SeatInventoryRepository();
