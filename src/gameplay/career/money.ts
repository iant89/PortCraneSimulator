/**
 * Player-facing USD uses a fixed nine-digit mask, grouped in thousands:
 * 0 -> $000,000,000 and 1250000 -> $001,250,000. Larger balances simply
 * expand instead of being truncated.
 */
export const usd = (value: number): string => {
  const n = Math.round(Number.isFinite(value) ? value : 0);
  const sign = n < 0 ? '-' : '';
  const digits = Math.abs(n).toString().padStart(9, '0');
  return `${sign}$${digits.replace(/\B(?=(\d{3})+(?!\d))/g, ',')}`;
};

export const signedUsd = (value: number): string => {
  const n = Math.round(Number.isFinite(value) ? value : 0);
  return `${n >= 0 ? '+' : '-'}${usd(Math.abs(n))}`;
};
