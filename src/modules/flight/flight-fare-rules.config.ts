// Provisional MVP policy pending team alignment. The database stores one refund
// fee per fare, so it applies to both 24-hour bands. BR-12 and UC-03 govern the
// service fee and fare difference text, respectively.
export const mvpFareRulesPolicy = {
  minimumHoursBeforeDeparture: 3,
  serviceFeeNonRefundable: true,
  serviceFeeRuleKey: 'serviceFeeVoluntary',
  fareDifferenceRuleKey: 'positiveFareDifference',
} as const;
