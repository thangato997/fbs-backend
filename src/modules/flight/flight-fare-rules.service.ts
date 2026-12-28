import { i18next } from '../../config/i18n.js';
import { toSafeId, toVndNumber } from '../../database/dto.js';
import type { CabinClass } from '../../database/models/FlightFareClass.model.js';
import { flightFareClassRepository } from '../../database/repositories/flight.repositories.js';
import { AppError } from '../common/apiResponse.js';
import { mvpFareRulesPolicy } from './flight-fare-rules.config.js';
import type { SupportedLocale } from './flight-search.timezone.js';

export interface FareRulesBaggageDto {
  carryOnKg: number;
  checkedBaggageKg: number;
  carryOnNote: string;
  checkedBaggageNote: string;
}

export interface FareRulesRefundPolicyDto {
  allowed: boolean;
  feeBefore24h?: number;
  feeWithin24h?: number;
  serviceFeeNonRefundable: boolean;
  summaryText: string;
}

export interface FareRulesExchangePolicyDto {
  allowed: boolean;
  feeBeforeFlight?: number;
  minimumHoursBeforeDeparture?: number;
  fareDifferenceRule?: string;
  summaryText: string;
}

export interface FareRulesLocalizedSectionDto {
  title: string;
  rules: string[];
}

export interface FareRulesDataDto {
  flightId: number;
  fareClassId: number;
  classCode: string;
  fareFamilyName: string;
  cabinClass: CabinClass;
  baggage: FareRulesBaggageDto;
  refundPolicy: FareRulesRefundPolicyDto;
  exchangePolicy: FareRulesExchangePolicyDto;
  localizedSections: FareRulesLocalizedSectionDto[];
}

const VND_FORMATTERS: Record<SupportedLocale, Intl.NumberFormat> = {
  vi: new Intl.NumberFormat('vi', { style: 'currency', currency: 'VND' }),
  en: new Intl.NumberFormat('en', { style: 'currency', currency: 'VND' }),
};

export async function getFlightFareRules(
  flightId: number,
  fareClassId: number,
  locale: SupportedLocale = 'vi',
): Promise<FareRulesDataDto> {
  const fare = await flightFareClassRepository.findOne({ id: fareClassId, flightId });
  if (!fare) {
    throw new AppError({ statusCode: 404, code: 'NOT_FOUND' });
  }

  const t = i18next.getFixedT(locale, 'translation', 'flight.fareRules');
  const money = VND_FORMATTERS[locale];
  const carryOnKg: number = fare.carryOnKg;
  const checkedBaggageKg: number = fare.checkedBaggageKg;
  const carryOnNote = t(carryOnKg <= 0 ? 'noCarryOn' : 'carryOn', { kg: carryOnKg });
  const checkedBaggageNote = t(checkedBaggageKg <= 0 ? 'noChecked' : 'checked', {
    kg: checkedBaggageKg,
  });
  const serviceFeeRule = t(mvpFareRulesPolicy.serviceFeeRuleKey);
  const fareDifferenceRule = t(mvpFareRulesPolicy.fareDifferenceRuleKey);
  const { minimumHoursBeforeDeparture, serviceFeeNonRefundable } = mvpFareRulesPolicy;

  const refundable = Boolean(fare.refundable);
  const exchangeable = Boolean(fare.exchangeable);
  const refundFee = refundable ? toVndNumber(fare.refundFee) : undefined;
  const exchangeFee = exchangeable ? toVndNumber(fare.exchangeFee) : undefined;

  const refundSummary = refundFee === undefined
    ? t('refundDisallowed')
    : t(refundFee === 0 ? 'refundFree' : 'refundWithFee', { fee: money.format(refundFee) });
  const refundRules = refundFee === undefined ? [refundSummary] : [refundSummary, serviceFeeRule];

  const exchangeSummary = exchangeFee === undefined
    ? t('exchangeDisallowed')
    : t(exchangeFee === 0 ? 'exchangeFree' : 'exchangeWithFee', {
      fee: money.format(exchangeFee),
      hours: minimumHoursBeforeDeparture,
    });
  const exchangeRules = exchangeFee === undefined
    ? [exchangeSummary]
    : [exchangeSummary, fareDifferenceRule];

  const refundPolicy: FareRulesRefundPolicyDto = {
    allowed: refundable,
    serviceFeeNonRefundable,
    ...(refundFee === undefined ? {} : { feeBefore24h: refundFee, feeWithin24h: refundFee }),
    summaryText: refundRules.join(' '),
  };
  const exchangePolicy: FareRulesExchangePolicyDto = {
    allowed: exchangeable,
    ...(exchangeFee === undefined ? {} : {
      feeBeforeFlight: exchangeFee,
      minimumHoursBeforeDeparture,
      fareDifferenceRule,
    }),
    summaryText: exchangeRules.join(' '),
  };

  return {
    flightId: toSafeId(fare.flightId),
    fareClassId: toSafeId(fare.id),
    classCode: fare.classCode,
    fareFamilyName: fare.fareFamilyName,
    cabinClass: fare.cabinClass,
    baggage: { carryOnKg, checkedBaggageKg, carryOnNote, checkedBaggageNote },
    refundPolicy,
    exchangePolicy,
    localizedSections: [
      { title: t('baggageTitle'), rules: [carryOnNote, checkedBaggageNote] },
      { title: t('refundTitle'), rules: refundRules },
      { title: t('exchangeTitle'), rules: exchangeRules },
    ],
  };
}
