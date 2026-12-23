import { toSafeId, toVndNumber } from '../../database/dto.js';
import {
  type Airport,
  airportRepository,
  type CabinClass,
  type Flight,
  type FlightFareClass,
  flightRepository,
  FlightStatus,
} from '../../database/index.js';
import { AppError, type ErrorDetail, type PageMeta } from '../common/apiResponse.js';
import {
  getDefaultMvpPricingConfig,
  type MvpFlightPricingConfig,
} from './flight-pricing.config.js';
import { calculateAllInFare } from './flight-pricing.helper.js';
import type {
  DepartureTimeSlot,
  FlightSearchInput,
  FlightSearchSortBy,
} from './flight-search.schema.js';
import {
  type AirportEndpointInfoDto,
  classifyDepartureTimeSlot,
  computeDayOffset,
  formatAirportEndpointInfo,
  getUtcBoundsForLocalDate,
  type SupportedLocale,
} from './flight-search.timezone.js';

export type Clock = () => Date;

export const DOMESTIC_CUTOFF_HOURS = 3;
export const INTERNATIONAL_CUTOFF_HOURS = 6;
const MS_PER_HOUR = 3_600_000;
const MS_PER_MINUTE = 60_000;

const ELIGIBLE_FLIGHT_STATUSES = new Set<FlightStatus>([
  FlightStatus.ON_TIME,
  FlightStatus.DELAYED,
]);

export interface EligibleFlightCandidate {
  flightId: number;
  flightNumber: string;
  status: FlightStatus;
  isInternational: boolean;
  airlineCode: string;
  airlineName: string;
  airlineLogoUrl: string | null;
  aircraftModel: string;
  departure: AirportEndpointInfoDto;
  arrival: AirportEndpointInfoDto;
  durationMinutes: number;
  localDepartureSlot: DepartureTimeSlot;
  fareClasses: FlightFareClass[];
}

export interface SegmentCandidateResult {
  segmentIndex: number;
  origin: string;
  destination: string;
  departDate: string;
  isInternational: boolean;
  cutoffHours: number;
  candidates: EligibleFlightCandidate[];
}

export interface FindEligibleCandidatesOptions {
  locale?: SupportedLocale;
  clock?: Clock;
}

export interface SearchFlightsOptions extends FindEligibleCandidatesOptions {
  pricingConfig?: MvpFlightPricingConfig;
}

export interface FareHighlightItemDto {
  included: boolean;
  text: string;
}

export interface FareFamilyOptionDto {
  fareClassId: number;
  classCode: string;
  fareFamilyName: string;
  cabinClass: CabinClass;
  isPopular: boolean;
  baseFare: number;
  taxAmount: number;
  surcharge: number;
  serviceFee: number;
  totalAllInPerAdult: number;
  totalAllInPerChild: number | null;
  totalAllInPerInfant: number | null;
  totalAllInAllPassengers: number;
  currency: 'VND';
  seatsAvailable: number;
  carryOnKg: number;
  checkedBaggageKg: number;
  seatSelectionFree: boolean;
  refundable: boolean;
  refundFee: number | null;
  exchangeable: boolean;
  exchangeFee: number | null;
  highlights: FareHighlightItemDto[];
}

export interface FlightSegmentSummaryDto {
  flightId: number;
  flightNumber: string;
  airlineCode: string;
  airlineName: string;
  airlineLogoUrl: string | null;
  aircraftModel: string;
  departure: AirportEndpointInfoDto;
  arrival: AirportEndpointInfoDto;
  durationMinutes: number;
}

export interface FlightItineraryCardDto {
  itineraryId: string;
  segmentIndex: number;
  isInternational: boolean;
  airlineCode: string;
  airlineName: string;
  airlineLogoUrl: string | null;
  primaryFlightNumber: string;
  aircraftModel: string;
  departure: AirportEndpointInfoDto;
  arrival: AirportEndpointInfoDto;
  totalDurationMinutes: number;
  durationDisplay: string;
  stopsCount: number;
  stopSummaryText: string;
  layovers: Array<{
    airportCode: string;
    airportName: string;
    durationMinutes: number;
    meetsMct: boolean;
  }>;
  lowestAllInPrice: number;
  currency: 'VND';
  segments: FlightSegmentSummaryDto[];
  fareFamilies: FareFamilyOptionDto[];
}

export interface FlightSearchFilterAggregationsDto {
  stops: {
    directMinPrice: number | null;
    oneStopMinPrice: number | null;
    twoPlusStopsMinPrice: number | null;
  };
  airlines: Array<{
    airlineCode: string;
    airlineName: string;
    minPrice: number;
    flightCount: number;
  }>;
  priceRange: {
    min: number;
    max: number;
  };
}

export interface FlightSearchSegmentResultDto {
  segmentIndex: number;
  origin: string;
  destination: string;
  departDate: string;
  flights: FlightItineraryCardDto[];
}

export interface FlightSearchDataDto {
  segmentResults: FlightSearchSegmentResultDto[];
  filterAggregations: FlightSearchFilterAggregationsDto;
  pagination: PageMeta;
}

export function isInternationalRoute(
  originCountryCode: string,
  destinationCountryCode: string,
): boolean {
  return !(
    originCountryCode.toUpperCase() === 'VN' &&
    destinationCountryCode.toUpperCase() === 'VN'
  );
}

export function getCutoffHours(isInternational: boolean): number {
  return isInternational ? INTERNATIONAL_CUTOFF_HOURS : DOMESTIC_CUTOFF_HOURS;
}

export function meetsSalesCutoff(
  departureTimeUtc: Date,
  nowUtc: Date,
  isInternational: boolean,
): boolean {
  const cutoffMs = getCutoffHours(isInternational) * MS_PER_HOUR;
  return departureTimeUtc.getTime() - nowUtc.getTime() >= cutoffMs;
}

function mapEligibleFlight(params: {
  flight: Flight;
  depAirport: Airport;
  arrAirport: Airport;
  isInternational: boolean;
  requiredSeats: number;
  input: FlightSearchInput;
  locale: SupportedLocale;
}): EligibleFlightCandidate | null {
  const { flight, depAirport, arrAirport, isInternational, requiredSeats, input, locale } =
    params;

  if (!ELIGIBLE_FLIGHT_STATUSES.has(flight.status)) {
    return null;
  }

  const eligibleFareClasses = (flight.fareClasses ?? []).filter(
    (fc) => fc.cabinClass === input.cabinClass && fc.seatsAvailable >= requiredSeats,
  );
  if (eligibleFareClasses.length === 0) {
    return null;
  }

  const airline = flight.airline;
  const aircraft = flight.aircraft;
  if (!airline || !aircraft) {
    return null;
  }

  const departureTime = new Date(flight.departureTime);
  const arrivalTime = new Date(flight.arrivalTime);
  const dayOffset = computeDayOffset(
    departureTime,
    depAirport.timezone,
    arrivalTime,
    arrAirport.timezone,
  );

  const durationMinutes = Math.max(
    0,
    Math.round((arrivalTime.getTime() - departureTime.getTime()) / MS_PER_MINUTE),
  );

  return {
    flightId: toSafeId(flight.id),
    flightNumber: flight.flightNumber,
    status: flight.status,
    isInternational,
    airlineCode: airline.codeIata,
    airlineName: airline.name,
    airlineLogoUrl: airline.logoUrl ?? null,
    aircraftModel: aircraft.modelName,
    departure: formatAirportEndpointInfo({
      airport: {
        codeIata: depAirport.codeIata,
        cityName: depAirport.cityName,
        airportName: depAirport.airportName,
        timezone: depAirport.timezone,
        terminal: flight.departureTerminal ?? null,
      },
      utcDate: departureTime,
      dayOffset: 0,
      locale,
    }),
    arrival: formatAirportEndpointInfo({
      airport: {
        codeIata: arrAirport.codeIata,
        cityName: arrAirport.cityName,
        airportName: arrAirport.airportName,
        timezone: arrAirport.timezone,
        terminal: flight.arrivalTerminal ?? null,
      },
      utcDate: arrivalTime,
      dayOffset,
      locale,
    }),
    durationMinutes,
    localDepartureSlot: classifyDepartureTimeSlot(departureTime, depAirport.timezone),
    fareClasses: eligibleFareClasses,
  };
}

export class FlightSearchService {
  private readonly defaultClock: Clock;

  constructor(defaultClock: Clock = () => new Date()) {
    this.defaultClock = defaultClock;
  }

  async findEligibleSegmentCandidates(
    input: FlightSearchInput,
    options: FindEligibleCandidatesOptions = {},
  ): Promise<SegmentCandidateResult[]> {
    const locale = options.locale ?? 'vi';
    const nowUtc = (options.clock ?? this.defaultClock)();
    const requiredSeats = input.passengers.adult + input.passengers.child;

    const requestedCodes = input.segments.flatMap((s) => [s.origin, s.destination]);
    const airports = await airportRepository.findByCodesIata(requestedCodes);
    const airportByCode = new Map(airports.map((a) => [a.codeIata.toUpperCase(), a]));

    const missingDetails: ErrorDetail[] = [];
    input.segments.forEach((segment, index) => {
      if (!airportByCode.has(segment.origin)) {
        missingDetails.push({
          field: `segments.${index}.origin`,
          reason:
            locale === 'en'
              ? `Unknown origin airport code: ${segment.origin}`
              : `Mã sân bay đi không tồn tại: ${segment.origin}`,
        });
      }
      if (!airportByCode.has(segment.destination)) {
        missingDetails.push({
          field: `segments.${index}.destination`,
          reason:
            locale === 'en'
              ? `Unknown destination airport code: ${segment.destination}`
              : `Mã sân bay đến không tồn tại: ${segment.destination}`,
        });
      }
    });

    if (missingDetails.length > 0) {
      throw new AppError({
        statusCode: 400,
        code: 'VALIDATION_FAILED',
        details: missingDetails,
      });
    }

    // Validate BR-04 cutoff for all segments before issuing DB queries
    const preparedSegments = input.segments.map((segment, segmentIndex) => {
      const depAirport = airportByCode.get(segment.origin)!;
      const arrAirport = airportByCode.get(segment.destination)!;
      const isInternational = isInternationalRoute(
        depAirport.countryCode,
        arrAirport.countryCode,
      );
      const cutoffHours = getCutoffHours(isInternational);
      const cutoffMs = cutoffHours * MS_PER_HOUR;
      const { startUtc, endUtcExclusive } = getUtcBoundsForLocalDate(
        segment.departDate,
        depAirport.timezone,
      );

      if (endUtcExclusive.getTime() - nowUtc.getTime() <= cutoffMs) {
        throw new AppError({
          statusCode: 400,
          code: 'VALIDATION_FAILED',
          details: [
            {
              field: `segments.${segmentIndex}.departDate`,
              reason:
                locale === 'en'
                  ? `Departure date ${segment.departDate} is within the ${cutoffHours}h sales cutoff (BR-04)`
                  : `Ngày khởi hành ${segment.departDate} nằm trong thời gian ngừng bán ${cutoffHours} giờ trước giờ bay (BR-04)`,
            },
          ],
        });
      }

      const effectiveStartUtc = new Date(
        Math.max(startUtc.getTime(), nowUtc.getTime() + cutoffMs),
      );

      return {
        segmentIndex,
        segment,
        depAirport,
        arrAirport,
        isInternational,
        cutoffHours,
        effectiveStartUtc,
        endUtcExclusive,
      };
    });

    // Execute segment queries in parallel (optimizes ROUND_TRIP latency)
    const results = await Promise.all(
      preparedSegments.map(async (prep) => {
        const flights = await flightRepository.searchDirectFlights({
          departureAirportId: toSafeId(prep.depAirport.id),
          arrivalAirportId: toSafeId(prep.arrAirport.id),
          departureStartUtc: prep.effectiveStartUtc,
          departureEndUtcExclusive: prep.endUtcExclusive,
          cabinClass: input.cabinClass,
          minSeatsAvailable: requiredSeats,
        });

        const candidates: EligibleFlightCandidate[] = [];
        for (const flight of flights) {
          const depTime = new Date(flight.departureTime);
          if (!meetsSalesCutoff(depTime, nowUtc, prep.isInternational)) {
            continue;
          }
          const mapped = mapEligibleFlight({
            flight,
            depAirport: prep.depAirport,
            arrAirport: prep.arrAirport,
            isInternational: prep.isInternational,
            requiredSeats,
            input,
            locale,
          });
          if (mapped) {
            candidates.push(mapped);
          }
        }

        return {
          segmentIndex: prep.segmentIndex,
          origin: prep.segment.origin,
          destination: prep.segment.destination,
          departDate: prep.segment.departDate,
          isInternational: prep.isInternational,
          cutoffHours: prep.cutoffHours,
          candidates,
        };
      }),
    );

    return results;
  }

  async searchFlights(
    input: FlightSearchInput,
    options: SearchFlightsOptions = {},
  ): Promise<FlightSearchDataDto> {
    const locale = options.locale ?? 'vi';
    const pricingConfig = options.pricingConfig ?? getDefaultMvpPricingConfig();

    const segmentCandidates = await this.findEligibleSegmentCandidates(input, {
      locale,
      clock: options.clock,
    });

    const allPreFilterItems: Array<{
      candidate: EligibleFlightCandidate;
      card: FlightItineraryCardDto;
    }> = [];

    const segmentCards = segmentCandidates.map((seg) => {
      const items = seg.candidates.map((candidate) => {
        const card = buildItineraryCard({
          candidate,
          segmentIndex: seg.segmentIndex,
          departDate: seg.departDate,
          input,
          pricingConfig,
          locale,
        });
        return { candidate, card };
      });
      allPreFilterItems.push(...items);
      return {
        segmentIndex: seg.segmentIndex,
        origin: seg.origin,
        destination: seg.destination,
        departDate: seg.departDate,
        items,
      };
    });

    const filterAggregations = computeFilterAggregations(
      allPreFilterItems.map((item) => item.card),
    );

    const filteredAndSortedSegments = segmentCards.map((seg) => {
      const filtered = seg.items
        .filter((item) => matchesAllFilters(item.candidate, item.card, input))
        .sort((a, b) => compareItineraryCards(a.card, b.card, input.sortBy))
        .map((item) => item.card);

      return {
        segmentIndex: seg.segmentIndex,
        origin: seg.origin,
        destination: seg.destination,
        departDate: seg.departDate,
        allFlights: filtered,
      };
    });

    const totalElements = Math.max(
      0,
      ...filteredAndSortedSegments.map((seg) => seg.allFlights.length),
    );
    const totalPages = totalElements === 0 ? 0 : Math.ceil(totalElements / input.size);
    const startIdx = input.page * input.size;
    const endIdx = startIdx + input.size;

    const segmentResults: FlightSearchSegmentResultDto[] = filteredAndSortedSegments.map(
      (seg) => ({
        segmentIndex: seg.segmentIndex,
        origin: seg.origin,
        destination: seg.destination,
        departDate: seg.departDate,
        flights: seg.allFlights.slice(startIdx, endIdx),
      }),
    );

    return {
      segmentResults,
      filterAggregations,
      pagination: {
        page: input.page,
        size: input.size,
        totalElements,
        totalPages,
      },
    };
  }
}

function formatDurationDisplay(totalMinutes: number, locale: SupportedLocale): string {
  const hours = Math.floor(totalMinutes / 60);
  const minutes = totalMinutes % 60;
  return locale === 'en' ? `${hours}h ${minutes}m` : `${hours}g ${minutes}p`;
}

function buildFareHighlights(
  fc: FlightFareClass,
  locale: SupportedLocale,
): FareHighlightItemDto[] {
  const refundFee = toVndNumber(fc.refundFee);
  const exchangeFee = toVndNumber(fc.exchangeFee);

  if (locale === 'en') {
    return [
      { included: fc.carryOnKg > 0, text: `Carry-on ${fc.carryOnKg}kg` },
      {
        included: fc.checkedBaggageKg > 0,
        text:
          fc.checkedBaggageKg > 0
            ? `Checked baggage ${fc.checkedBaggageKg}kg`
            : 'No checked baggage',
      },
      {
        included: fc.refundable,
        text: fc.refundable
          ? refundFee === 0
            ? 'Free refund'
            : 'Refundable with fee'
          : 'Non-refundable',
      },
      {
        included: fc.exchangeable,
        text: fc.exchangeable
          ? exchangeFee === 0
            ? 'Free flight change'
            : 'Flight change allowed'
          : 'No flight changes',
      },
    ];
  }

  return [
    { included: fc.carryOnKg > 0, text: `Hành lý xách tay ${fc.carryOnKg}kg` },
    {
      included: fc.checkedBaggageKg > 0,
      text:
        fc.checkedBaggageKg > 0
          ? `Hành lý ký gửi ${fc.checkedBaggageKg}kg`
          : 'Không gồm hành lý ký gửi',
    },
    {
      included: fc.refundable,
      text: fc.refundable
        ? refundFee === 0
          ? 'Hoàn vé miễn phí'
          : 'Được hoàn vé (có phí)'
        : 'Không hoàn vé',
    },
    {
      included: fc.exchangeable,
      text: fc.exchangeable
        ? exchangeFee === 0
          ? 'Đổi lịch bay miễn phí'
          : 'Được đổi lịch bay'
        : 'Không hỗ trợ đổi lịch',
    },
  ];
}

function buildItineraryCard(params: {
  candidate: EligibleFlightCandidate;
  segmentIndex: number;
  departDate: string;
  input: FlightSearchInput;
  pricingConfig: MvpFlightPricingConfig;
  locale: SupportedLocale;
}): FlightItineraryCardDto {
  const { candidate, segmentIndex, departDate, input, pricingConfig, locale } = params;

  const fareFamilies: FareFamilyOptionDto[] = candidate.fareClasses
    .map((fc) => {
      const pricing = calculateAllInFare({
        passengers: input.passengers,
        fareComponents: {
          baseFare: fc.baseFare,
          taxAmount: fc.taxAmount,
          surcharge: fc.surcharge,
          serviceFee: pricingConfig.serviceFeeVnd,
        },
        policy: pricingConfig.policy,
      });

      return {
        fareClassId: toSafeId(fc.id),
        classCode: fc.classCode,
        fareFamilyName: fc.fareFamilyName,
        cabinClass: fc.cabinClass,
        isPopular: Boolean(fc.isPopular),
        ...pricing,
        seatsAvailable: fc.seatsAvailable,
        carryOnKg: fc.carryOnKg,
        checkedBaggageKg: fc.checkedBaggageKg,
        seatSelectionFree: Boolean(fc.seatSelectionFree),
        refundable: Boolean(fc.refundable),
        refundFee: fc.refundable ? toVndNumber(fc.refundFee) : null,
        exchangeable: Boolean(fc.exchangeable),
        exchangeFee: fc.exchangeable ? toVndNumber(fc.exchangeFee) : null,
        highlights: buildFareHighlights(fc, locale),
      };
    })
    .sort((a, b) => a.totalAllInPerAdult - b.totalAllInPerAdult || a.fareClassId - b.fareClassId);

  const lowestAllInPrice = fareFamilies[0]?.totalAllInPerAdult ?? 0;
  const compactFlightNo = candidate.flightNumber.toLowerCase().replace(/\s+/g, '');
  const compactDate = departDate.replace(/-/g, '');

  const segmentSummary: FlightSegmentSummaryDto = {
    flightId: candidate.flightId,
    flightNumber: candidate.flightNumber,
    airlineCode: candidate.airlineCode,
    airlineName: candidate.airlineName,
    airlineLogoUrl: candidate.airlineLogoUrl,
    aircraftModel: candidate.aircraftModel,
    departure: candidate.departure,
    arrival: candidate.arrival,
    durationMinutes: candidate.durationMinutes,
  };

  return {
    itineraryId: `itin_${compactFlightNo}_${compactDate}_${candidate.flightId}`,
    segmentIndex,
    isInternational: candidate.isInternational,
    airlineCode: candidate.airlineCode,
    airlineName: candidate.airlineName,
    airlineLogoUrl: candidate.airlineLogoUrl,
    primaryFlightNumber: candidate.flightNumber,
    aircraftModel: candidate.aircraftModel,
    departure: candidate.departure,
    arrival: candidate.arrival,
    totalDurationMinutes: candidate.durationMinutes,
    durationDisplay: formatDurationDisplay(candidate.durationMinutes, locale),
    stopsCount: 0,
    stopSummaryText: locale === 'en' ? 'Direct' : 'Bay thẳng',
    layovers: [],
    lowestAllInPrice,
    currency: 'VND',
    segments: [segmentSummary],
    fareFamilies,
  };
}

function computeFilterAggregations(
  cards: FlightItineraryCardDto[],
): FlightSearchFilterAggregationsDto {
  if (cards.length === 0) {
    return {
      stops: {
        directMinPrice: null,
        oneStopMinPrice: null,
        twoPlusStopsMinPrice: null,
      },
      airlines: [],
      priceRange: { min: 0, max: 0 },
    };
  }

  let directMinPrice: number | null = null;
  let oneStopMinPrice: number | null = null;
  let twoPlusStopsMinPrice: number | null = null;
  let minPrice = Number.POSITIVE_INFINITY;
  let maxPrice = 0;

  const airlineMap = new Map<
    string,
    { airlineCode: string; airlineName: string; minPrice: number; flightCount: number }
  >();

  for (const card of cards) {
    const price = card.lowestAllInPrice;
    if (price < minPrice) minPrice = price;
    if (price > maxPrice) maxPrice = price;

    if (card.stopsCount === 0) {
      directMinPrice = directMinPrice === null ? price : Math.min(directMinPrice, price);
    } else if (card.stopsCount === 1) {
      oneStopMinPrice = oneStopMinPrice === null ? price : Math.min(oneStopMinPrice, price);
    } else {
      twoPlusStopsMinPrice =
        twoPlusStopsMinPrice === null ? price : Math.min(twoPlusStopsMinPrice, price);
    }

    const existing = airlineMap.get(card.airlineCode);
    if (!existing) {
      airlineMap.set(card.airlineCode, {
        airlineCode: card.airlineCode,
        airlineName: card.airlineName,
        minPrice: price,
        flightCount: 1,
      });
    } else {
      existing.minPrice = Math.min(existing.minPrice, price);
      existing.flightCount += 1;
    }
  }

  const airlines = Array.from(airlineMap.values()).sort((a, b) =>
    a.airlineCode.localeCompare(b.airlineCode),
  );

  return {
    stops: {
      directMinPrice,
      oneStopMinPrice,
      twoPlusStopsMinPrice,
    },
    airlines,
    priceRange: {
      min: Number.isFinite(minPrice) ? minPrice : 0,
      max: maxPrice,
    },
  };
}

function matchesAllFilters(
  candidate: EligibleFlightCandidate,
  card: FlightItineraryCardDto,
  input: FlightSearchInput,
): boolean {
  if (input.directOnly && card.stopsCount > 0) {
    return false;
  }

  const filters = input.filters;
  if (!filters) {
    return true;
  }

  if (filters.maxStops !== undefined && card.stopsCount > filters.maxStops) {
    return false;
  }

  if (
    filters.airlineCodes &&
    filters.airlineCodes.length > 0 &&
    !filters.airlineCodes.includes(card.airlineCode)
  ) {
    return false;
  }

  if (
    filters.departureTimeSlots &&
    filters.departureTimeSlots.length > 0 &&
    !filters.departureTimeSlots.includes(candidate.localDepartureSlot)
  ) {
    return false;
  }

  if (filters.priceRange) {
    if (
      filters.priceRange.min !== undefined &&
      card.lowestAllInPrice < filters.priceRange.min
    ) {
      return false;
    }
    if (
      filters.priceRange.max !== undefined &&
      card.lowestAllInPrice > filters.priceRange.max
    ) {
      return false;
    }
  }

  return true;
}

function compareItineraryCards(
  a: FlightItineraryCardDto,
  b: FlightItineraryCardDto,
  sortBy: FlightSearchSortBy,
): number {
  const depA = Date.parse(a.departure.utcDateTime);
  const depB = Date.parse(b.departure.utcDateTime);
  const idA = a.segments[0]?.flightId ?? 0;
  const idB = b.segments[0]?.flightId ?? 0;

  switch (sortBy) {
    case 'DURATION_ASC':
      return (
        a.totalDurationMinutes - b.totalDurationMinutes ||
        a.lowestAllInPrice - b.lowestAllInPrice ||
        depA - depB ||
        idA - idB
      );
    case 'DEPARTURE_ASC':
      return depA - depB || a.lowestAllInPrice - b.lowestAllInPrice || idA - idB;
    case 'DEPARTURE_DESC':
      return depB - depA || a.lowestAllInPrice - b.lowestAllInPrice || idA - idB;
    case 'PRICE_ASC':
    default:
      return a.lowestAllInPrice - b.lowestAllInPrice || depA - depB || idA - idB;
  }
}

export const flightSearchService = new FlightSearchService();
