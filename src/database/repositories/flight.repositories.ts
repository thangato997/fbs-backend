import { Op, QueryTypes, type Transaction } from 'sequelize';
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
    const trimmed = keyword.trim();
    if (trimmed.length === 0) {
      return [];
    }
    const escaped = trimmed.replace(/[\\%_]/g, '\\$&');
    const clampedLimit = Math.min(Math.max(1, Math.trunc(limit)), 50);

    return this.findAll({
      ...options,
      where: {
        [Op.or]: [
          { codeIata: { [Op.like]: `${escaped.toUpperCase()}%` } },
          { cityName: { [Op.like]: `%${escaped}%` } },
          { airportName: { [Op.like]: `%${escaped}%` } },
        ],
      },
      limit: clampedLimit,
      order: [['codeIata', 'ASC']],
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
        { model: Airline, as: 'airline', where: { isActive: true }, required: true },
        { model: Aircraft, as: 'aircraft', required: true },
        { model: Airport, as: 'departureAirport', required: true },
        { model: Airport, as: 'arrivalAirport', required: true },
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
}

export const airlineRepository = new AirlineRepository();
export const airportRepository = new AirportRepository();
export const aircraftRepository = new AircraftRepository();
export const flightRepository = new FlightRepository();
export const flightFareClassRepository = new FlightFareClassRepository();
export const seatInventoryRepository = new SeatInventoryRepository();
