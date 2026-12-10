import { type NumberFormatter } from './money';

const BYTE_UNITS = ['kilobyte', 'megabyte', 'gigabyte', 'terabyte'] as const;

/**
 * A file size as a person reads it, in their locale: `41,2 MB`, `1,3 GB`.
 * Steps of 1024, so a figure matches what a file manager shows for the same
 * file; the unit names are the short Intl ones.
 */
export function formatBytes(bytes: number, format: NumberFormatter): string {
  const unitOptions = { style: 'unit', unitDisplay: 'short', maximumFractionDigits: 1 } as const;
  if (bytes < 1024) return format.number(bytes, { ...unitOptions, unit: 'byte' });
  let value = bytes / 1024;
  let unit = 0;
  while (value >= 1024 && unit < BYTE_UNITS.length - 1) {
    value /= 1024;
    unit += 1;
  }
  return format.number(value, { ...unitOptions, unit: BYTE_UNITS[unit] });
}
