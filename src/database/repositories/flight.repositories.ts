import { Op } from 'sequelize';
import {
  Aircraft,
  Airline,
  Airport,
  Flight,
  FlightFareClass,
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

  async searchByKeyword(keyword: string, limit = 10): Promise<Airport[]> {
    const pattern = `%${keyword.trim()}%`;
    return this.findAll({
      where: {
        [Op.or]: [
          { codeIata: { [Op.like]: pattern } },
          { cityName: { [Op.like]: pattern } },
          { airportName: { [Op.like]: pattern } },
        ],
      },
      limit,
      order: [['codeIata', 'ASC']],
    });
  }
}

export class AircraftRepository extends BaseRepository<Aircraft> {
  constructor() {
    super(Aircraft);
  }
}

export class FlightRepository extends BaseRepository<Flight> {
  constructor() {
    super(Flight);
  }

  async findWithDetails(id: number, options?: QueryOptions): Promise<Flight | null> {
    return this.findById(id, {
      include: [
        { model: Airline, as: 'airline' },
        { model: Aircraft, as: 'aircraft' },
        { model: Airport, as: 'departureAirport' },
        { model: Airport, as: 'arrivalAirport' },
        { model: FlightFareClass, as: 'fareClasses' },
      ],
      ...options,
    });
  }
}

export class FlightFareClassRepository extends BaseRepository<FlightFareClass> {
  constructor() {
    super(FlightFareClass);
  }

  async findByFlightId(flightId: number, options?: QueryOptions): Promise<FlightFareClass[]> {
    return this.findAll({
      where: { flightId },
      order: [['baseFare', 'ASC']],
      ...options,
    });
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
      where: { flightId, status: SeatStatus.AVAILABLE },
      order: [['seatNumber', 'ASC']],
      ...options,
    });
  }
}

export const airlineRepository = new AirlineRepository();
export const airportRepository = new AirportRepository();
export const aircraftRepository = new AircraftRepository();
export const flightRepository = new FlightRepository();
export const flightFareClassRepository = new FlightFareClassRepository();
export const seatInventoryRepository = new SeatInventoryRepository();
