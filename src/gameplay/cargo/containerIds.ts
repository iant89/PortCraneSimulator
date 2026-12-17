/**
 * ISO 6346 container identification: a three-letter owner code, the
 * equipment category letter (U for freight containers), a six-digit serial
 * number and a check digit, written "ABCU 123456-7" (spec §10.2).
 */

/** Letter values skip multiples of 11 (A=10, B=12 … K=21, L=23 …). */
const letterValue = (ch: string): number => {
  const order = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ';
  let v = 10;
  for (const c of order) {
    if (v % 11 === 0) v++;
    if (c === ch) return v;
    v++;
  }
  throw new Error(`Invalid owner code letter: ${ch}`);
};

/** ISO 6346 check digit for the first ten characters ("ABCU123456"). */
export const isoCheckDigit = (ownerAndSerial: string): number => {
  const s = ownerAndSerial.replace(/[\s-]/g, '').toUpperCase();
  if (!/^[A-Z]{4}\d{6}$/.test(s)) throw new Error(`Malformed container number: ${ownerAndSerial}`);
  let sum = 0;
  for (let i = 0; i < 10; i++) {
    const c = s[i];
    const v = i < 4 ? letterValue(c) : Number(c);
    sum += v * 2 ** i;
  }
  return (sum % 11) % 10;
};

/** Format a full container ID with its check digit, e.g. "AMLU 482731-4". */
export const formatContainerId = (ownerCode: string, serial: number): string => {
  const prefix = `${ownerCode.toUpperCase()}U`;
  const digits = String(serial).padStart(6, '0');
  return `${prefix} ${digits}-${isoCheckDigit(prefix + digits)}`;
};

/** True when the check digit of a formatted ID is correct. */
export const isValidContainerId = (id: string): boolean => {
  const m = /^([A-Z]{4})\s?(\d{6})-?(\d)$/.exec(id.trim().toUpperCase());
  if (!m) return false;
  return isoCheckDigit(m[1] + m[2]) === Number(m[3]);
};

export interface ShippingLine {
  /** Three-letter owner code (the fourth letter, U, is the category). */
  ownerCode: string;
  name: string;
  /** Livery colour of the line's boxes, CSS hex. */
  color: string;
}

/** Fictional container lines operating at the terminal. */
export const SHIPPING_LINES: readonly ShippingLine[] = [
  { ownerCode: 'AML', name: 'Atlas Meridian Lines', color: '#1f5d8c' },
  { ownerCode: 'BRC', name: 'Boreal Container Co.', color: '#b5332e' },
  { ownerCode: 'CBS', name: 'Coral Bay Shipping', color: '#2f7d4a' },
  { ownerCode: 'HLV', name: 'Halvorsen Line', color: '#d88b1f' },
  { ownerCode: 'PCR', name: 'Pacific Crescent', color: '#6b6f75' },
  { ownerCode: 'TWG', name: 'Tidewater Global', color: '#7a2f8c' },
  { ownerCode: 'NSE', name: 'North Sea Express', color: '#2b8c8c' },
  { ownerCode: 'KST', name: 'Kestrel Ocean Freight', color: '#8c5a2b' },
];
