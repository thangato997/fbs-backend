import { createHmac } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import {
  buildVnpayPaymentUrl,
  buildVnpaySignData,
  encodeVnpayValue,
  findMissingVnpayFields,
  formatVnpayDateTime,
  normalizeVnpayIpAddress,
  normalizeVnpayParams,
  signVnpayParams,
  verifyVnpaySignature,
} from '../../src/modules/payment/vnpay.util.js';

const SECRET = 'unit-test-vnpay-hash-secret-0123456789abcdef';

describe('VNPay v2.1.0 signing utilities (BE-12)', () => {
  it('encodes spaces as + and sorts ASCII keys while excluding signature fields', () => {
    const params = {
      vnp_OrderInfo: 'Thanh toan ve VX8K9P',
      vnp_Amount: '203000000',
      vnp_TxnRef: 'VX8K9PABC',
      vnp_SecureHash: 'ignored',
      vnp_SecureHashType: 'HmacSHA512',
    };

    expect(encodeVnpayValue('Thanh toan ve VX8K9P')).toBe('Thanh+toan+ve+VX8K9P');
    const signData = buildVnpaySignData(params);
    expect(signData).toBe(
      'vnp_Amount=203000000&vnp_OrderInfo=Thanh+toan+ve+VX8K9P&vnp_TxnRef=VX8K9PABC',
    );

    const expected = createHmac('sha512', SECRET).update(signData, 'utf8').digest('hex');
    expect(signVnpayParams(params, SECRET)).toBe(expected);
  });

  it('excludes empty string parameters from signData and signature verification', () => {
    const withEmpty = {
      vnp_TxnRef: 'VX8K9PABC',
      vnp_Amount: '203000000',
      vnp_ResponseCode: '24',
      vnp_BankTranNo: '',
      vnp_CardType: '',
    };
    const withoutEmpty = {
      vnp_TxnRef: 'VX8K9PABC',
      vnp_Amount: '203000000',
      vnp_ResponseCode: '24',
    };

    expect(buildVnpaySignData(withEmpty)).toBe(buildVnpaySignData(withoutEmpty));
    const hash = signVnpayParams(withoutEmpty, SECRET);
    expect(verifyVnpaySignature(withEmpty, hash, SECRET)).toBe(true);
  });

  it('verifies signatures timing-safely and rejects tampered payloads or malformed hashes', () => {
    const params = {
      vnp_TxnRef: 'VX8K9PABC',
      vnp_Amount: '203000000',
      vnp_ResponseCode: '00',
      vnp_OrderInfo: 'Thanh toan ve VX8K9P',
    };
    const hash = signVnpayParams(params, SECRET);

    expect(verifyVnpaySignature(params, hash, SECRET)).toBe(true);
    expect(verifyVnpaySignature(params, hash.toUpperCase(), SECRET)).toBe(true);
    expect(verifyVnpaySignature({ ...params, vnp_Amount: '1' }, hash, SECRET)).toBe(false);
    expect(verifyVnpaySignature(params, 'not-a-hash', SECRET)).toBe(false);
    expect(verifyVnpaySignature(params, hash.slice(0, 127), SECRET)).toBe(false);
    expect(verifyVnpaySignature(params, null, SECRET)).toBe(false);
  });

  it('builds a signed payment URL that verifies back from parsed query params', () => {
    const params = {
      vnp_Version: '2.1.0',
      vnp_Command: 'pay',
      vnp_TmnCode: 'FBSDEV01',
      vnp_Amount: '203000000',
      vnp_BankCode: 'VNPAYQR',
      vnp_CreateDate: '20270220070000',
      vnp_CurrCode: 'VND',
      vnp_ExpireDate: '20270220071500',
      vnp_IpAddr: '127.0.0.1',
      vnp_Locale: 'vn',
      vnp_OrderInfo: 'Thanh toan ve VX8K9P',
      vnp_OrderType: 'other',
      vnp_ReturnUrl: 'https://fbs-web.vn/booking/result/VX8K9P',
      vnp_TxnRef: 'VX8K9PABC',
    };

    const url = new URL(
      buildVnpayPaymentUrl({
        baseUrl: 'https://sandbox.vnpayment.vn/paymentv2/vpcpay.html',
        params,
        hashSecret: SECRET,
      }),
    );

    expect(url.origin + url.pathname).toBe('https://sandbox.vnpayment.vn/paymentv2/vpcpay.html');
    expect(url.searchParams.get('vnp_SecureHashType')).toBe('HmacSHA512');
    expect(url.searchParams.get('vnp_Amount')).toBe('203000000');
    expect(url.searchParams.get('vnp_SecureHash')).toMatch(/^[0-9a-f]{128}$/);

    const parsed = Object.fromEntries(url.searchParams.entries());
    expect(verifyVnpaySignature(parsed, parsed.vnp_SecureHash, SECRET)).toBe(true);
  });

  it('formats UTC dates as GMT+7 yyyyMMddHHmmss for VNPay', () => {
    expect(formatVnpayDateTime(new Date('2027-02-20T00:00:00.000Z'))).toBe('20270220070000');
    expect(formatVnpayDateTime(new Date('2027-02-20T00:15:00.000Z'))).toBe('20270220071500');
    expect(formatVnpayDateTime(new Date('2027-12-31T20:30:05.000Z'))).toBe('20280101033005');
    expect(() => formatVnpayDateTime(new Date('invalid'))).toThrow(RangeError);
  });

  it('normalizes IPv4/IPv6-mapped client IPs and falls back to loopback', () => {
    expect(normalizeVnpayIpAddress('203.113.10.5')).toBe('203.113.10.5');
    expect(normalizeVnpayIpAddress('::ffff:127.0.0.1')).toBe('127.0.0.1');
    expect(normalizeVnpayIpAddress('203.113.10.5, 10.0.0.1')).toBe('203.113.10.5');
    expect(normalizeVnpayIpAddress('::1')).toBe('127.0.0.1');
    expect(normalizeVnpayIpAddress(null)).toBe('127.0.0.1');
  });

  it('normalizes Express query/body values and detects missing required IPN fields', () => {
    expect(
      normalizeVnpayParams({
        vnp_TxnRef: 'VX8K9PABC',
        vnp_Amount: 203000000,
        nested: { ignore: true },
        array: ['first', 'second'],
      }),
    ).toEqual({
      vnp_TxnRef: 'VX8K9PABC',
      vnp_Amount: '203000000',
      array: 'first',
    });
    expect(normalizeVnpayParams(null)).toEqual({});
    expect(normalizeVnpayParams(['not', 'object'])).toEqual({});

    expect(findMissingVnpayFields({})).toEqual([
      'vnp_TxnRef',
      'vnp_Amount',
      'vnp_ResponseCode',
      'vnp_SecureHash',
    ]);
    expect(
      findMissingVnpayFields({
        vnp_TxnRef: 'VX8K9PABC',
        vnp_Amount: '203000000',
        vnp_ResponseCode: '00',
        vnp_SecureHash: 'abc',
      }),
    ).toEqual([]);
  });
});
