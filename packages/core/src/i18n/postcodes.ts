import { normalizePostcode } from '../utils.js';

/**
 * WC_Validation::is_postcode — per-country formats for the countries WC
 * checks; every other country gets a generic plausibility check.
 */
const POSTCODE_PATTERNS: Record<string, RegExp> = {
  AT: /^\d{4}$/,
  BA: /^\d{5}$/,
  BE: /^\d{4}$/,
  BR: /^\d{5}-?\d{3}$/,
  CA: /^[ABCEGHJKLMNPRSTVXY]\d[ABCEGHJ-NPRSTV-Z] ?\d[ABCEGHJ-NPRSTV-Z]\d$/,
  CH: /^\d{4}$/,
  CZ: /^\d{3} ?\d{2}$/,
  DE: /^\d{5}$/,
  DK: /^(DK-)?\d{4}$/,
  ES: /^([0-4]\d|5[0-2])\d{3}$/,
  GB: /^([A-Z]{1,2}\d[A-Z\d]? ?\d[A-Z]{2}|GIR ?0A{2})$/,
  HU: /^\d{4}$/,
  IE: /^([AC-FHKNPRTV-Y]\d{2}|D6W) ?[0-9AC-FHKNPRTV-Y]{4}$/,
  IN: /^[1-9]\d{5}$/,
  JP: /^\d{3}-?\d{4}$/,
  LI: /^94[89]\d$/,
  NL: /^[1-9]\d{3} ?[A-Z]{2}$/,
  NO: /^\d{4}$/,
  PL: /^\d{2}-\d{3}$/,
  PR: /^\d{5}(-\d{4})?$/,
  PT: /^\d{4}-\d{3}$/,
  SI: /^\d{4}$/,
  SK: /^\d{3} ?\d{2}$/,
  US: /^\d{5}(-\d{4})?$/,
};

export function isValidPostcode(postcode: string, country: string): boolean {
  const value = postcode.trim().toUpperCase();
  const pattern = POSTCODE_PATTERNS[country.toUpperCase()];
  if (pattern) return pattern.test(value);
  const clean = normalizePostcode(value);
  return clean.length >= 2 && clean.length <= 10 && /^[A-Z0-9]+$/.test(clean);
}
