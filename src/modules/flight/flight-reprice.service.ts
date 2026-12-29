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
  PassengerType,
} from '../../database/index.js';
import { AppError, type RepriceChange } from '../common/apiResponse.js';
import { ELIGIBLE_FLIGHT_STATUSES, type Clock as SharedClock } from './flight-common.js';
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
  getCutoffHours,
  isInternationalRoute,
  meetsSalesCutoff,
} from './flight-search.service.js';
import {
  type AirportEndpointInfoDto,
  computeDayOffset,
  formatAirportEndpointInfo,
  type SupportedLocale,
} from './flight-search.timezone.js';

export type Clock = SharedClock;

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
  segmentFieldPrefix?: string;
}

export type QuoteSegmentInput = Pick<RepriceSelectedSegmentInput, 'flightId' | 'fareClassId'>;

export interface QuoteInput {
  selectedSegments: QuoteSegmentInput[];
  passengers: RepriceInput['passengers'];
}

export interface QuoteResult {
  pricedSegments: PricedSegment[];
  priceBreakdown: RepricePriceBreakdownDto;
  isInternational: boolean;
  locale: SupportedLocale;
  now: Date;
}

export interface ResolvedSegment {
  input: QuoteSegmentInput;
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

export interface PricedSegment {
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

function formatSegmentField(prefix: string, index: number, key: 'flightId' | 'fareClassId'): string {
  return prefix === 'selectedSegments'
    ? `${prefix}.${index}.${key}`
    : `${prefix}[${index}].${key}`;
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

interface UnitTotalsAccumulator {
  baseFare: Decimal;
  taxAndSurcharge: Decimal;
  serviceFee: Decimal;
  totalAllIn: Decimal;
}

function createUnitTotalsAccumulator(): UnitTotalsAccumulator {
  return {
    baseFare: new Decimal(0),
    taxAndSurcharge: new Decimal(0),
    serviceFee: new Decimal(0),
    totalAllIn: new Decimal(0),
  };
}

function accumulateUnitTotals(
  totals: UnitTotalsAccumulator,
  unit: UnitPriceBreakdown,
): void {
  totals.baseFare = totals.baseFare.plus(unit.unitBaseFare);
  totals.taxAndSurcharge = totals.taxAndSurcharge.plus(unit.unitTaxAndSurcharge);
  totals.serviceFee = totals.serviceFee.plus(unit.unitServiceFee);
  totals.totalAllIn = totals.totalAllIn.plus(unit.unitTotalAllIn);
}

function buildPassengerBreakdownItem(
  passengerType: PassengerType,
  count: number,
  totals: UnitTotalsAccumulator,
): RepricePassengerBreakdownItemDto {
  return {
    passengerType,
    count,
    unitBaseFare: toVndNumber(totals.baseFare),
    // Per OpenAPI RepriceData, passenger-level unitTaxAndSurcharge bundles service fee
    // so that unitBaseFare + unitTaxAndSurcharge === unitTotalAllIn.
    unitTaxAndSurcharge: toVndNumber(totals.taxAndSurcharge.plus(totals.serviceFee)),
    unitTotalAllIn: toVndNumber(totals.totalAllIn),
  };
}

function buildPriceBreakdown(
  pricedSegments: PricedSegment[],
  passengers: RepriceInput['passengers'],
): RepricePriceBreakdownDto {
  let totalBaseFare = new Decimal(0);
  let totalTaxAndSurcharge = new Decimal(0);
  let totalServiceFee = new Decimal(0);

  const unitTotals = {
    ADT: createUnitTotalsAccumulator(),
    CHD: createUnitTotalsAccumulator(),
    INF: createUnitTotalsAccumulator(),
  };

  for (const priced of pricedSegments) {
    const { ADT, CHD, INF } = priced.unitPrices;

    totalBaseFare = totalBaseFare.plus(new Decimal(ADT.unitBaseFare).times(passengers.adult));
    totalTaxAndSurcharge = totalTaxAndSurcharge.plus(
      new Decimal(ADT.unitTaxAndSurcharge).times(passengers.adult),
    );
    totalServiceFee = totalServiceFee.plus(
      new Decimal(ADT.unitServiceFee).times(passengers.adult),
    );
    accumulateUnitTotals(unitTotals.ADT, ADT);

    if (passengers.child > 0 && CHD) {
      totalBaseFare = totalBaseFare.plus(new Decimal(CHD.unitBaseFare).times(passengers.child));
      totalTaxAndSurcharge = totalTaxAndSurcharge.plus(
        new Decimal(CHD.unitTaxAndSurcharge).times(passengers.child),
      );
      totalServiceFee = totalServiceFee.plus(
        new Decimal(CHD.unitServiceFee).times(passengers.child),
      );
      accumulateUnitTotals(unitTotals.CHD, CHD);
    }

    if (passengers.infant > 0 && INF) {
      totalBaseFare = totalBaseFare.plus(new Decimal(INF.unitBaseFare).times(passengers.infant));
      totalTaxAndSurcharge = totalTaxAndSurcharge.plus(
        new Decimal(INF.unitTaxAndSurcharge).times(passengers.infant),
      );
      totalServiceFee = totalServiceFee.plus(
        new Decimal(INF.unitServiceFee).times(passengers.infant),
      );
      accumulateUnitTotals(unitTotals.INF, INF);
    }
  }

  const passengerBreakdown: RepricePassengerBreakdownItemDto[] = [
    buildPassengerBreakdownItem(PassengerType.ADT, passengers.adult, unitTotals.ADT),
  ];
  if (passengers.child > 0) {
    passengerBreakdown.push(
      buildPassengerBreakdownItem(PassengerType.CHD, passengers.child, unitTotals.CHD),
    );
  }
  if (passengers.infant > 0) {
    passengerBreakdown.push(
      buildPassengerBreakdownItem(PassengerType.INF, passengers.infant, unitTotals.INF),
    );
  }

  const totalBaseFareInt = toVndNumber(totalBaseFare);
  const totalTaxAndSurchargeInt = toVndNumber(totalTaxAndSurcharge);
  const totalServiceFeeInt = toVndNumber(totalServiceFee);

  return {
    totalBaseFare: totalBaseFareInt,
    totalTaxAndSurcharge: totalTaxAndSurchargeInt,
    totalServiceFee: totalServiceFeeInt,
    totalAllInAmount: toVndNumber(totalBaseFare.plus(totalTaxAndSurcharge).plus(totalServiceFee)),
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

  async quote(input: QuoteInput, options: RepriceOptions = {}): Promise<QuoteResult> {
    const locale = options.locale ?? 'vi';
    const pricingConfig = options.pricingConfig ?? getDefaultMvpPricingConfig();
    const now = (options.clock ?? this.defaultClock)();
    const fieldPrefix = options.segmentFieldPrefix ?? 'selectedSegments';

    const uniqueFlightIds = Array.from(
      new Set(input.selectedSegments.map((segment) => segment.flightId)),
    );
    const uniqueFareClassIds = Array.from(
      new Set(input.selectedSegments.map((segment) => segment.fareClassId)),
    );

    const loadedFlights = await flightRepository.findForReprice(
      uniqueFlightIds,
      uniqueFareClassIds,
    );
    const flightById = new Map<number, Flight>();
    for (const flight of loadedFlights) {
      flightById.set(toSafeId(flight.id), flight);
    }

    const resolvedSegments: ResolvedSegment[] = input.selectedSegments.map(
      (selected, index) => {
        const flight = flightById.get(selected.flightId);
        if (!flight) {
          throw buildInvalidSegmentError(
            formatSegmentField(fieldPrefix, index, 'flightId'),
            i18next.t('flight.errors.repriceFlightNotFound', {
              lng: locale,
              flightId: selected.flightId,
            }),
          );
        }

        if (!ELIGIBLE_FLIGHT_STATUSES.has(flight.status)) {
          throw buildInvalidSegmentError(
            formatSegmentField(fieldPrefix, index, 'flightId'),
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
            formatSegmentField(fieldPrefix, index, 'fareClassId'),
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
            formatSegmentField(fieldPrefix, index, 'flightId'),
            i18next.t('flight.errors.repriceFlightUnavailable', {
              lng: locale,
              flightId: selected.flightId,
            }),
          );
        }

        const isInternational = isInternationalRoute(
          departureAirport.countryCode,
          arrivalAirport.countryCode,
        );
        const departureTime = new Date(flight.departureTime);
        if (!meetsSalesCutoff(departureTime, now, isInternational)) {
          throw buildInvalidSegmentError(
            formatSegmentField(fieldPrefix, index, 'flightId'),
            i18next.t('flight.errors.repriceCutoffViolated', {
              lng: locale,
              flightId: selected.flightId,
              hours: getCutoffHours(isInternational),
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
          isInternational,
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
    const isInternational = resolvedSegments.some((segment) => segment.isInternational);

    return { pricedSegments, priceBreakdown, isInternational, locale, now };
  }

  async reprice(
    input: RepriceInput,
    options: RepriceOptions = {},
  ): Promise<RepriceDataDto> {
    const { pricedSegments, priceBreakdown, isInternational, locale, now } =
      await this.quote(input, options);
    const newTotalAmount = priceBreakdown.totalAllInAmount;

    const quotedTotalDecimal = input.selectedSegments.reduce(
      (sum, segment) => sum.plus(new Decimal(segment.quotedTotalAmount)),
      new Decimal(0),
    );
    const priceChanged = !new Decimal(newTotalAmount).eq(quotedTotalDecimal);

    const tokenSegments = pricedSegments.map((priced) => ({
      flightId: toSafeId(priced.resolved.flight.id),
      fareClassId: toSafeId(priced.resolved.fareClass.id),
    }));

    const { token, expiresAt } = repriceTokenService.sign({
      segments: tokenSegments,
      passengers: input.passengers,
      totalAmount: newTotalAmount,
      isInternational,
      now,
    });

    if (priceChanged) {
      const oldTotalAmount = quotedTotalDecimal.isInteger()
        ? toVndNumber(quotedTotalDecimal)
        : quotedTotalDecimal.toNumber();
      const repriceChange: RepriceChange = {
        oldTotalAmount,
        newTotalAmount,
        priceDifference: new Decimal(newTotalAmount).minus(quotedTotalDecimal).toNumber(),
        newRepriceToken: token,
        expiresAt: expiresAt.toISOString(),
      };

      throw new AppError({
        statusCode: 409,
        code: 'PRICE_CHANGED',
        repriceChange,
      });
    }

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
