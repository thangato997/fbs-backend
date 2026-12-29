import { toSafeId, toVndNumber } from '../../database/dto.js';
import type {
  Aircraft,
  Airline,
  Airport,
  Booking,
  BookingPassenger,
  BookingSegment,
  Flight,
} from '../../database/index.js';
import {
  computeDayOffset,
  formatAirportEndpointInfo,
  type AirportEndpointInfoDto,
  type SupportedLocale,
} from '../flight/flight-search.timezone.js';
import { toFullNameIata } from '../member/member.service.js';

export interface BookingSegmentSummaryDto {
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

export interface BookingPassengerDto {
  passengerId: number;
  type: string;
  title: string;
  lastName: string;
  firstName: string;
  fullNameIata: string;
}

export interface BookingPriceBreakdownDto {
  totalBaseFare: number;
  totalTaxAndSurcharge: number;
  totalServiceFee: number;
  totalSeatFee: number;
  totalBaggageFee: number;
  totalMealFee: number;
  totalInsuranceFee: number;
  totalAncillary: number;
  promoCode: string | null;
  discountAmount: number;
  grandTotal: number;
  currency: string;
}

export interface BookingCreatedDataDto {
  bookingId: number;
  pnrCode: string;
  status: string;
  ttlExpiresAt: string;
  ttlRemainingSeconds: number;
  contact: {
    fullName: string;
    email: string;
    phone: string;
  };
  segments: BookingSegmentSummaryDto[];
  passengers: BookingPassengerDto[];
  priceBreakdown: BookingPriceBreakdownDto;
}

export interface FlightSummarySource {
  flightNumber: string;
  departureTerminal?: string | null;
  arrivalTerminal?: string | null;
  departureTime: Date | string;
  arrivalTime: Date | string;
  airline: Pick<Airline, 'codeIata' | 'name' | 'logoUrl'>;
  aircraft: Pick<Aircraft, 'modelName'>;
  departureAirport: Pick<Airport, 'codeIata' | 'cityName' | 'airportName' | 'timezone'>;
  arrivalAirport: Pick<Airport, 'codeIata' | 'cityName' | 'airportName' | 'timezone'>;
}

export type LoadedFlight = Flight & {
  airline: Airline;
  aircraft: Aircraft;
  departureAirport: Airport;
  arrivalAirport: Airport;
};

export type BookingPassengerSummarySource = Pick<
  BookingPassenger,
  'id' | 'passengerType' | 'title' | 'lastName' | 'firstName'
>;

export interface BookingSegmentWithFlight {
  segment: Pick<BookingSegment, 'flightId'>;
  flight: FlightSummarySource;
}

function toSegmentSummary(
  { flight, segment }: BookingSegmentWithFlight,
  locale: SupportedLocale,
): BookingSegmentSummaryDto {
  const { airline, aircraft, departureAirport, arrivalAirport } = flight;
  const departureTime = new Date(flight.departureTime);
  const arrivalTime = new Date(flight.arrivalTime);
  const dayOffset = computeDayOffset(
    departureTime,
    departureAirport.timezone,
    arrivalTime,
    arrivalAirport.timezone,
  );

  return {
    flightId: toSafeId(segment.flightId),
    flightNumber: flight.flightNumber,
    airlineCode: airline.codeIata,
    airlineName: airline.name,
    airlineLogoUrl: airline.logoUrl ?? null,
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
    durationMinutes: Math.round((arrivalTime.getTime() - departureTime.getTime()) / 60_000),
  };
}

export function toBookingCreatedData(params: {
  booking: Booking;
  segments: BookingSegmentWithFlight[];
  passengers: BookingPassengerSummarySource[];
  locale: SupportedLocale;
  now: Date;
}): BookingCreatedDataDto {
  const { booking, segments, passengers, locale, now } = params;
  const ttlExpiresAt = new Date(booking.ttlExpiresAt);

  return {
    bookingId: toSafeId(booking.id),
    pnrCode: booking.bookingCode,
    status: booking.status,
    ttlExpiresAt: ttlExpiresAt.toISOString(),
    ttlRemainingSeconds: Math.max(0, Math.floor((ttlExpiresAt.getTime() - now.getTime()) / 1000)),
    contact: {
      fullName: booking.contactFullName,
      email: booking.contactEmail,
      phone: booking.contactPhone,
    },
    segments: segments.map((item) => toSegmentSummary(item, locale)),
    passengers: passengers.map((passenger) => ({
      passengerId: toSafeId(passenger.id),
      type: passenger.passengerType,
      title: passenger.title,
      lastName: passenger.lastName,
      firstName: passenger.firstName,
      fullNameIata: toFullNameIata(passenger.lastName, passenger.firstName),
    })),
    priceBreakdown: {
      totalBaseFare: toVndNumber(booking.totalBaseFare),
      totalTaxAndSurcharge: toVndNumber(booking.totalTax),
      totalServiceFee: toVndNumber(booking.totalServiceFee),
      totalSeatFee: 0,
      totalBaggageFee: 0,
      totalMealFee: 0,
      totalInsuranceFee: 0,
      totalAncillary: toVndNumber(booking.totalAncillary),
      promoCode: null,
      discountAmount: toVndNumber(booking.discountAmount),
      grandTotal: toVndNumber(booking.grandTotal),
      currency: booking.currency,
    },
  };
}
