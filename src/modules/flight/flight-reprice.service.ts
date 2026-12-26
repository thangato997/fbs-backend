import { Decimal } from 'decimal.js';
import { i18next } from '../../config/i18n.js';
import { toSafeId, toVndNumber } from '../../database/dto.js';
import {
  type Aircraft,
  type Airline,
  type Airport,
  type Flight,
  type FlightFareClass,
  flightRepository,
  FlightStatus,
  PassengerType,
} from '../../database/index.js';
import { AppError, type RepriceChange } from '../common/apiResponse.js';
import {
  getDefaultMvpPricingConfig,
  type MvpFlightPricingConfig,
} from './flight-pricing.config.js';
import { type AllInFareBreakdown, calculateAllInFare } from './flight-pricing.helper.js';
import type {
  RepriceInput,
  RepriceSelectedSegmentInput,
} from './flight-reprice.schema.js';
import { repriceTokenService } from './flight-reprice.token.js';
import {
  type AirportEndpointInfoDto,
  computeDayOffset,
  formatAirportEndpointInfo,
  type SupportedLocale,
} from './flight-search.timezone.js';
import { isInternationalRoute } from './flight-search.service.js';

export type Clock = () => Date;

const ELIGIBLE_FLIGHT_STATUSES = new Set<FlightStatus>([
  FlightStatus.ON_TIME,
  FlightStatus.DELAYED,
]);

export interface RepriceSegmentDto {
  flightId: number;
  fareClassId: number;
  fareFamilyName: string;
  flightNumber: string;
  airlineCode: string;
  airlineName: string;
  aircraftModel: string;
  departure: AirportEndpointInfoDto;
  arrival: AirportEndpointInfoDto;
  seatsAvailable: number;
}

export interface RepricePassengerBreakdownItemDto {
  passengerType: PassengerType;
  count: number;
  unitBaseFare: number;
  unitTaxAndSurcharge: number;
  unitTotalAllIn: number;
}

export interface RepricePriceBreakdownDto {
  totalBaseFare: number;
  totalTaxAndSurcharge: number;
  totalServiceFee: number;
  totalAllInAmount: number;
  currency: 'VND';
  passengerBreakdown: RepricePassengerBreakdownItemDto[];
}

export interface RepriceDataDto {
  repriceToken: string;
  expiresAt: string;
  priceChanged: boolean;
  isInternational: boolean;
  segments: RepriceSegmentDto[];
  priceBreakdown: RepricePriceBreakdownDto;
}

export interface RepriceOptions {
  locale?: SupportedLocale;
  pricingConfig?: MvpFlightPricingConfig;
  clock?: Clock;
}

interface ResolvedSegment {
  input: RepriceSelectedSegmentInput;
  flight: Flight;
  fareClass: FlightFareClass;
  airline: Airline;
  aircraft: Aircraft;
  departureAirport: Airport;
  arrivalAirport: Airport;
  isInternational: boolean;
}

interface UnitPriceBreakdown {
  unitBaseFare: number;
  unitTaxAndSurcharge: number;
  unitServiceFee: number;
  unitTotalAllIn: number;
}

interface PricedSegment {
  resolved: ResolvedSegment;
  fareBreakdown: AllInFareBreakdown;
  unitPrices: {
    ADT: UnitPriceBreakdown;
    CHD: UnitPriceBreakdown | null;
    INF: UnitPriceBreakdown | null;
  };
}

function buildInvalidSegmentError(field: string, reason: string): AppError {
  return new AppError({
    statusCode: 400,
    code: 'VALIDATION_FAILED',
    details: [{ field, reason }],
  });
}

function buildUnitPrices(params: {
  fareBreakdown: AllInFareBreakdown;
  passengers: RepriceInput['passengers'];
  pricingConfig: MvpFlightPricingConfig;
}): PricedSegment['unitPrices'] {
  const { fareBreakdown, passengers, pricingConfig } = params;
  const { policy } = pricingConfig;

  const adt: UnitPriceBreakdown = {
    unitBaseFare: fareBreakdown.baseFare,
    unitTaxAndSurcharge: fareBreakdown.taxAmount + fareBreakdown.surcharge,
    unitServiceFee: fareBreakdown.serviceFee,
    unitTotalAllIn: fareBreakdown.totalAllInPerAdult,
  };

  let child: UnitPriceBreakdown | null = null;
  if (passengers.child > 0 && fareBreakdown.totalAllInPerChild !== null) {
    const childTaxAndSurcharge =
      (policy.childFeeApplicability.tax ? fareBreakdown.taxAmount : 0) +
      (policy.childFeeApplicability.surcharge ? fareBreakdown.surcharge : 0);
    const childServiceFee = policy.childFeeApplicability.serviceFee
      ? fareBreakdown.serviceFee
      : 0;
    child = {
      // Derive the base fare from the helper total so ratio/rounding stays single-sourced.
      unitBaseFare:
        fareBreakdown.totalAllInPerChild - childTaxAndSurcharge - childServiceFee,
      unitTaxAndSurcharge: childTaxAndSurcharge,
      unitServiceFee: childServiceFee,
      unitTotalAllIn: fareBreakdown.totalAllInPerChild,
    };
  }

  let infant: UnitPriceBreakdown | null = null;
  if (passengers.infant > 0 && fareBreakdown.totalAllInPerInfant !== null) {
    const infantTaxAndSurcharge =
      (policy.infantFeeApplicability.tax ? fareBreakdown.taxAmount : 0) +
      (policy.infantFeeApplicability.surcharge ? fareBreakdown.surcharge : 0);
    const infantServiceFee = policy.infantFeeApplicability.serviceFee
      ? fareBreakdown.serviceFee
      : 0;
    infant = {
      unitBaseFare:
        fareBreakdown.totalAllInPerInfant - infantTaxAndSurcharge - infantServiceFee,
      unitTaxAndSurcharge: infantTaxAndSurcharge,
      unitServiceFee: infantServiceFee,
      unitTotalAllIn: fareBreakdown.totalAllInPerInfant,
    };
  }

  return { ADT: adt, CHD: child, INF: infant };
}

function buildPriceBreakdown(
  pricedSegments: PricedSegment[],
  passengers: RepriceInput['passengers'],
): RepricePriceBreakdownDto {
  let totalBaseFare = 0;
  let totalTaxAndSurcharge = 0;
  let totalServiceFee = 0;

  const unitTotals = {
    ADT: { baseFare: 0, taxAndSurcharge: 0, totalAllIn: 0 },
    CHD: { baseFare: 0, taxAndSurcharge: 0, totalAllIn: 0 },
    INF: { baseFare: 0, taxAndSurcharge: 0, totalAllIn: 0 },
  };

  for (const priced of pricedSegments) {
    const { ADT, CHD, INF } = priced.unitPrices;

    totalBaseFare += passengers.adult * ADT.unitBaseFare;
    totalTaxAndSurcharge += passengers.adult * ADT.unitTaxAndSurcharge;
    totalServiceFee += passengers.adult * ADT.unitServiceFee;
    unitTotals.ADT.baseFare += ADT.unitBaseFare;
    unitTotals.ADT.taxAndSurcharge += ADT.unitTaxAndSurcharge;
    unitTotals.ADT.totalAllIn += ADT.unitTotalAllIn;

    if (passengers.child > 0 && CHD) {
      totalBaseFare += passengers.child * CHD.unitBaseFare;
      totalTaxAndSurcharge += passengers.child * CHD.unitTaxAndSurcharge;
      totalServiceFee += passengers.child * CHD.unitServiceFee;
      unitTotals.CHD.baseFare += CHD.unitBaseFare;
      unitTotals.CHD.taxAndSurcharge += CHD.unitTaxAndSurcharge;
      unitTotals.CHD.totalAllIn += CHD.unitTotalAllIn;
    }

    if (passengers.infant > 0 && INF) {
      totalBaseFare += passengers.infant * INF.unitBaseFare;
      totalTaxAndSurcharge += passengers.infant * INF.unitTaxAndSurcharge;
      totalServiceFee += passengers.infant * INF.unitServiceFee;
      unitTotals.INF.baseFare += INF.unitBaseFare;
      unitTotals.INF.taxAndSurcharge += INF.unitTaxAndSurcharge;
      unitTotals.INF.totalAllIn += INF.unitTotalAllIn;
    }
  }

  const passengerBreakdown: RepricePassengerBreakdownItemDto[] = [
    {
      passengerType: PassengerType.ADT,
      count: passengers.adult,
      unitBaseFare: unitTotals.ADT.baseFare,
      unitTaxAndSurcharge: unitTotals.ADT.taxAndSurcharge,
      unitTotalAllIn: unitTotals.ADT.totalAllIn,
    },
  ];
  if (passengers.child > 0) {
    passengerBreakdown.push({
      passengerType: PassengerType.CHD,
      count: passengers.child,
      unitBaseFare: unitTotals.CHD.baseFare,
      unitTaxAndSurcharge: unitTotals.CHD.taxAndSurcharge,
      unitTotalAllIn: unitTotals.CHD.totalAllIn,
    });
  }
  if (passengers.infant > 0) {
    passengerBreakdown.push({
      passengerType: PassengerType.INF,
      count: passengers.infant,
      unitBaseFare: unitTotals.INF.baseFare,
      unitTaxAndSurcharge: unitTotals.INF.taxAndSurcharge,
      unitTotalAllIn: unitTotals.INF.totalAllIn,
    });
  }

  return {
    totalBaseFare,
    totalTaxAndSurcharge,
    totalServiceFee,
    totalAllInAmount: totalBaseFare + totalTaxAndSurcharge + totalServiceFee,
    currency: 'VND',
    passengerBreakdown,
  };
}

function mapSegmentDto(
  priced: PricedSegment,
  locale: SupportedLocale,
): RepriceSegmentDto {
  const { resolved } = priced;
  const { flight, fareClass, airline, aircraft, departureAirport, arrivalAirport } =
    resolved;

  const departureTime = new Date(flight.departureTime);
  const arrivalTime = new Date(flight.arrivalTime);
  const dayOffset = computeDayOffset(
    departureTime,
    departureAirport.timezone,
    arrivalTime,
    arrivalAirport.timezone,
  );

  return {
    flightId: toSafeId(flight.id),
    fareClassId: toSafeId(fareClass.id),
    fareFamilyName: fareClass.fareFamilyName,
    flightNumber: flight.flightNumber,
    airlineCode: airline.codeIata,
    airlineName: airline.name,
    aircraftModel: aircraft.modelName,
    departure: formatAirportEndpointInfo({
      airport: {
        codeIata: departureAirport.codeIata,
        cityName: departureAirport.cityName,
        airportName: departureAirport.airportName,
        timezone: departureAirport.timezone,
        terminal: flight.departureTerminal ?? null,
      },
      utcDate: departureTime,
      dayOffset: 0,
      locale,
    }),
    arrival: formatAirportEndpointInfo({
      airport: {
        codeIata: arrivalAirport.codeIata,
        cityName: arrivalAirport.cityName,
        airportName: arrivalAirport.airportName,
        timezone: arrivalAirport.timezone,
        terminal: flight.arrivalTerminal ?? null,
      },
      utcDate: arrivalTime,
      dayOffset,
      locale,
    }),
    seatsAvailable: fareClass.seatsAvailable,
  };
}

export class FlightRepriceService {
  private readonly defaultClock: Clock;

  constructor(defaultClock: Clock = () => new Date()) {
    this.defaultClock = defaultClock;
  }

  async reprice(
    input: RepriceInput,
    options: RepriceOptions = {},
  ): Promise<RepriceDataDto> {
    const locale = options.locale ?? 'vi';
    const pricingConfig = options.pricingConfig ?? getDefaultMvpPricingConfig();
    const now = (options.clock ?? this.defaultClock)();

    const uniqueFlightIds = Array.from(
      new Set(input.selectedSegments.map((segment) => segment.flightId)),
    );
    const loadedFlights = await Promise.all(
      uniqueFlightIds.map((flightId) => flightRepository.findWithDetails(flightId)),
    );
    const flightById = new Map<number, Flight>();
    uniqueFlightIds.forEach((flightId, index) => {
      const flight = loadedFlights[index];
      if (flight) {
        flightById.set(flightId, flight);
      }
    });

    const resolvedSegments: ResolvedSegment[] = input.selectedSegments.map(
      (selected, index) => {
        const flight = flightById.get(selected.flightId);
        if (!flight) {
          throw buildInvalidSegmentError(
            `selectedSegments.${index}.flightId`,
            i18next.t('flight.errors.repriceFlightNotFound', {
              lng: locale,
              flightId: selected.flightId,
            }),
          );
        }

        if (!ELIGIBLE_FLIGHT_STATUSES.has(flight.status)) {
          throw buildInvalidSegmentError(
            `selectedSegments.${index}.flightId`,
            i18next.t('flight.errors.repriceFlightUnavailable', {
              lng: locale,
              flightId: selected.flightId,
            }),
          );
        }

        const fareClass = (flight.fareClasses ?? []).find(
          (candidate) => toSafeId(candidate.id) === selected.fareClassId,
        );
        if (!fareClass) {
          throw buildInvalidSegmentError(
            `selectedSegments.${index}.fareClassId`,
            i18next.t('flight.errors.repriceFareClassNotFound', {
              lng: locale,
              fareClassId: selected.fareClassId,
            }),
          );
        }

        const { airline, aircraft, departureAirport, arrivalAirport } = flight;
        if (
          !airline ||
          airline.isActive === false ||
          !aircraft ||
          !departureAirport ||
          !arrivalAirport
        ) {
          throw buildInvalidSegmentError(
            `selectedSegments.${index}.flightId`,
            i18next.t('flight.errors.repriceFlightUnavailable', {
              lng: locale,
              flightId: selected.flightId,
            }),
          );
        }

        return {
          input: selected,
          flight,
          fareClass,
          airline,
          aircraft,
          departureAirport,
          arrivalAirport,
          isInternational: isInternationalRoute(
            departureAirport.countryCode,
            arrivalAirport.countryCode,
          ),
        };
      },
    );

    const requiredSeats = input.passengers.adult + input.passengers.child;
    const hasInsufficientSeats = resolvedSegments.some(
      (segment) => segment.fareClass.seatsAvailable < requiredSeats,
    );
    if (hasInsufficientSeats) {
      throw new AppError({ statusCode: 409, code: 'OUT_OF_SEATS' });
    }

    const pricedSegments: PricedSegment[] = resolvedSegments.map((resolved) => {
      const fareBreakdown = calculateAllInFare({
        passengers: input.passengers,
        fareComponents: {
          baseFare: resolved.fareClass.baseFare,
          taxAmount: resolved.fareClass.taxAmount,
          surcharge: resolved.fareClass.surcharge,
          serviceFee: pricingConfig.serviceFeeVnd,
        },
        policy: pricingConfig.policy,
      });

      return {
        resolved,
        fareBreakdown,
        unitPrices: buildUnitPrices({
          fareBreakdown,
          passengers: input.passengers,
          pricingConfig,
        }),
      };
    });

    const priceBreakdown = buildPriceBreakdown(pricedSegments, input.passengers);
    const newTotalAmount = priceBreakdown.totalAllInAmount;

    const quotedTotalDecimal = input.selectedSegments.reduce(
      (sum, segment) => sum.plus(new Decimal(segment.quotedTotalAmount)),
      new Decimal(0),
    );
    const quotedTotalAmount = toVndNumber(quotedTotalDecimal);

    const isInternational = resolvedSegments.some((segment) => segment.isInternational);
    const tokenSegments = resolvedSegments.map((segment) => ({
      flightId: toSafeId(segment.flight.id),
      fareClassId: toSafeId(segment.fareClass.id),
    }));

    if (newTotalAmount !== quotedTotalAmount) {
      const { token, expiresAt } = repriceTokenService.sign({
        segments: tokenSegments,
        passengers: input.passengers,
        totalAmount: newTotalAmount,
        isInternational,
        now,
      });
      const repriceChange: RepriceChange = {
        oldTotalAmount: quotedTotalAmount,
        newTotalAmount,
        priceDifference: newTotalAmount - quotedTotalAmount,
        newRepriceToken: token,
        expiresAt: expiresAt.toISOString(),
      };

      throw new AppError({
        statusCode: 409,
        code: 'PRICE_CHANGED',
        repriceChange,
      });
    }

    const { token, expiresAt } = repriceTokenService.sign({
      segments: tokenSegments,
      passengers: input.passengers,
      totalAmount: newTotalAmount,
      isInternational,
      now,
    });

    return {
      repriceToken: token,
      expiresAt: expiresAt.toISOString(),
      priceChanged: false,
      isInternational,
      segments: pricedSegments.map((priced) => mapSegmentDto(priced, locale)),
      priceBreakdown,
    };
  }
}

export const flightRepriceService = new FlightRepriceService();
