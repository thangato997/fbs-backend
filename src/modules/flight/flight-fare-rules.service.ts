import { i18next } from '../../config/i18n.js';
import { toSafeId, toVndNumber } from '../../database/dto.js';
import { flightFareClassRepository } from '../../database/repositories/flight.repositories.js';
import { AppError } from '../common/apiResponse.js';
import { mvpFareRulesPolicy } from './flight-fare-rules.config.js';
import type { SupportedLocale } from './flight-search.timezone.js';

export async function getFlightFareRules(
  flightId: number,
  fareClassId: number,
  locale: SupportedLocale = 'vi',
) {
  const fare = await flightFareClassRepository.findOne({ id: fareClassId, flightId });
  if (!fare) {
    throw new AppError({ statusCode: 404, code: 'NOT_FOUND' });
  }

  const t = i18next.getFixedT(locale, 'translation', 'flight.fareRules');
  const money = new Intl.NumberFormat(locale, { style: 'currency', currency: 'VND' });
  const carryOnKg: number = fare.carryOnKg;
  const checkedBaggageKg: number = fare.checkedBaggageKg;
  const carryOnNote = t(carryOnKg === 0 ? 'noCarryOn' : 'carryOn', { kg: carryOnKg });
  const checkedBaggageNote = t(checkedBaggageKg === 0 ? 'noChecked' : 'checked', {
    kg: checkedBaggageKg,
  });
  const serviceFeeRule = t(mvpFareRulesPolicy.serviceFeeRuleKey);
  const fareDifferenceRule = t(mvpFareRulesPolicy.fareDifferenceRuleKey);
  const { minimumHoursBeforeDeparture, serviceFeeNonRefundable } = mvpFareRulesPolicy;

  const refundable: boolean = fare.refundable;
  const exchangeable: boolean = fare.exchangeable;
  const refundFee = refundable ? toVndNumber(fare.refundFee) : undefined;
  const exchangeFee = exchangeable ? toVndNumber(fare.exchangeFee) : undefined;
  const refundSummary = refundFee === undefined
    ? t('refundDisallowed')
    : t(refundFee === 0 ? 'refundFree' : 'refundWithFee', { fee: money.format(refundFee) });
  const exchangeSummary = exchangeFee === undefined
    ? t('exchangeDisallowed')
    : t(exchangeFee === 0 ? 'exchangeFree' : 'exchangeWithFee', {
      fee: money.format(exchangeFee),
      hours: minimumHoursBeforeDeparture,
    });

  const refundPolicy = {
    allowed: refundable,
    serviceFeeNonRefundable,
    ...(refundFee === undefined ? {} : { feeBefore24h: refundFee, feeWithin24h: refundFee }),
    summaryText: `${refundSummary} ${serviceFeeRule}`,
  };
  const exchangePolicy = {
    allowed: exchangeable,
    ...(exchangeFee === undefined ? {} : {
      feeBeforeFlight: exchangeFee,
      minimumHoursBeforeDeparture,
      fareDifferenceRule,
    }),
    summaryText: exchangeFee === undefined ? exchangeSummary : `${exchangeSummary} ${fareDifferenceRule}`,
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
      { title: t('refundTitle'), rules: [refundPolicy.summaryText] },
      { title: t('exchangeTitle'), rules: [exchangePolicy.summaryText] },
    ],
  };
}
