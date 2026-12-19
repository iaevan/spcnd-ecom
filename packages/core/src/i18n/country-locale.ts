import { COUNTRIES_WITHOUT_POSTCODE } from './countries.js';
import { COUNTRIES_WITHOUT_STATES, getStates } from './states.js';

/**
 * Address-field locale (WC_Countries::get_country_locale +
 * get_default_address_fields): per-country labels, required/hidden flags and
 * field ordering. `getAddressFields(country)` returns the merged, ordered set.
 */

export type AddressField =
  | 'first_name'
  | 'last_name'
  | 'company'
  | 'country'
  | 'address_1'
  | 'address_2'
  | 'city'
  | 'state'
  | 'postcode';

export interface FieldLocale {
  label?: string;
  required?: boolean;
  hidden?: boolean;
  priority?: number;
}

export interface AddressFieldConfig {
  key: AddressField;
  label: string;
  required: boolean;
  hidden: boolean;
  priority: number;
}

export const DEFAULT_ADDRESS_FIELDS: Record<AddressField, AddressFieldConfig> = {
  first_name: {
    key: 'first_name',
    label: 'First name',
    required: true,
    hidden: false,
    priority: 10,
  },
  last_name: { key: 'last_name', label: 'Last name', required: true, hidden: false, priority: 20 },
  company: { key: 'company', label: 'Company name', required: false, hidden: false, priority: 30 },
  country: {
    key: 'country',
    label: 'Country / Region',
    required: true,
    hidden: false,
    priority: 40,
  },
  address_1: {
    key: 'address_1',
    label: 'Street address',
    required: true,
    hidden: false,
    priority: 50,
  },
  address_2: {
    key: 'address_2',
    label: 'Apartment, suite, unit, etc.',
    required: false,
    hidden: false,
    priority: 60,
  },
  city: { key: 'city', label: 'Town / City', required: true, hidden: false, priority: 70 },
  state: { key: 'state', label: 'State / County', required: true, hidden: false, priority: 80 },
  postcode: {
    key: 'postcode',
    label: 'Postcode / ZIP',
    required: true,
    hidden: false,
    priority: 90,
  },
};

type Locale = Partial<Record<AddressField, FieldLocale>>;

const HIDE_STATE: Locale = { state: { required: false, hidden: true } };
const POSTCODE_BEFORE_CITY: Locale = {
  postcode: { priority: 65 },
  state: { required: false, hidden: true },
};

export const COUNTRY_LOCALE: Record<string, Locale> = {
  AE: { postcode: { required: false, hidden: true }, state: { required: false } },
  AF: HIDE_STATE,
  AO: { postcode: { required: false, hidden: true }, state: { label: 'Province' } },
  AT: POSTCODE_BEFORE_CITY,
  AU: {
    city: { label: 'Suburb' },
    postcode: { label: 'Postcode' },
    state: { label: 'State' },
  },
  AX: { postcode: { priority: 65 }, state: { required: false, hidden: true } },
  BA: { postcode: { priority: 65 }, state: { label: 'Canton', required: false, hidden: true } },
  BD: { postcode: { required: false }, state: { label: 'District' } },
  BE: POSTCODE_BEFORE_CITY,
  BG: { state: { required: false } },
  BH: { postcode: { required: false }, state: { required: false } },
  BI: HIDE_STATE,
  BO: { postcode: { required: false, hidden: true }, state: { label: 'Department' } },
  BR: { state: { label: 'State' } },
  CA: { postcode: { label: 'Postal code' }, state: { label: 'Province' } },
  CH: { postcode: { priority: 65 }, state: { label: 'Canton', required: false } },
  CL: {
    city: { required: true },
    postcode: { required: false, hidden: false },
    state: { label: 'Region' },
  },
  CN: { state: { label: 'Province' } },
  CO: { postcode: { required: false }, state: { label: 'Department' } },
  CZ: HIDE_STATE,
  DE: POSTCODE_BEFORE_CITY,
  DK: POSTCODE_BEFORE_CITY,
  EE: POSTCODE_BEFORE_CITY,
  ES: { postcode: { priority: 65 }, state: { label: 'Province' } },
  FI: POSTCODE_BEFORE_CITY,
  FR: POSTCODE_BEFORE_CITY,
  GB: { postcode: { label: 'Postcode' }, state: { label: 'County', required: false } },
  GH: { postcode: { required: false }, state: { label: 'Region' } },
  GP: HIDE_STATE,
  GF: HIDE_STATE,
  HK: {
    postcode: { required: false },
    city: { label: 'Town / District' },
    state: { label: 'Region' },
  },
  HU: {
    last_name: { priority: 10 },
    first_name: { priority: 20 },
    postcode: { priority: 65 },
    city: { priority: 66 },
    state: { label: 'County', required: false },
  },
  ID: { state: { label: 'Province' } },
  IE: { postcode: { label: 'Eircode', required: false }, state: { label: 'County' } },
  IS: { postcode: { priority: 65 }, state: { required: false, hidden: true } },
  IL: { postcode: { priority: 65 }, state: { required: false, hidden: true } },
  IM: HIDE_STATE,
  IN: { postcode: { label: 'PIN Code' }, state: { label: 'State' } },
  IT: { postcode: { priority: 65 }, state: { label: 'Province', required: true } },
  JM: {
    city: { label: 'Town / City / Post Office' },
    postcode: { required: false, hidden: true },
    state: { label: 'Parish' },
  },
  JP: {
    last_name: { priority: 10 },
    first_name: { priority: 20 },
    postcode: { priority: 65 },
    state: { label: 'Prefecture', priority: 66 },
    city: { priority: 67 },
    address_1: { priority: 68 },
    address_2: { priority: 69 },
  },
  KR: HIDE_STATE,
  KW: HIDE_STATE,
  LB: HIDE_STATE,
  LI: {
    postcode: { priority: 65 },
    state: { label: 'Municipality', required: false, hidden: true },
  },
  LK: HIDE_STATE,
  LU: HIDE_STATE,
  LV: { state: { label: 'Municipality', required: false } },
  MQ: HIDE_STATE,
  MT: HIDE_STATE,
  MX: { state: { label: 'State' } },
  NG: { postcode: { required: false, hidden: true }, state: { label: 'State' } },
  NL: POSTCODE_BEFORE_CITY,
  NO: POSTCODE_BEFORE_CITY,
  NP: { state: { label: 'State / Zone' }, postcode: { required: false } },
  NZ: { postcode: { label: 'Postcode' }, state: { label: 'Region', required: false } },
  PL: POSTCODE_BEFORE_CITY,
  PR: { city: { label: 'Municipality' }, state: { required: false, hidden: true } },
  PT: HIDE_STATE,
  RE: HIDE_STATE,
  RO: { state: { label: 'County', required: true } },
  RS: {
    city: { required: true },
    postcode: { required: true },
    state: { label: 'District', required: false },
  },
  SG: { state: { required: false, hidden: true }, city: { required: false } },
  SK: POSTCODE_BEFORE_CITY,
  SI: POSTCODE_BEFORE_CITY,
  SE: POSTCODE_BEFORE_CITY,
  TR: { postcode: { priority: 65 }, state: { label: 'Province' } },
  UG: {
    postcode: { required: false, hidden: true },
    city: { label: 'Town / Village', required: true },
    state: { label: 'District', required: true },
  },
  US: { postcode: { label: 'ZIP Code' }, state: { label: 'State' } },
  VN: {
    state: { required: false, hidden: true },
    postcode: { priority: 65, required: false, hidden: false },
    address_2: { required: false, hidden: false },
  },
  YT: HIDE_STATE,
  ZA: { state: { label: 'Province' } },
};

/** Merged locale for one country (defaults + data-driven rules + overrides). */
export function getCountryLocale(country: string): Locale {
  const code = country.toUpperCase();
  const out: Locale = {};
  if (COUNTRIES_WITHOUT_STATES.includes(code)) out.state = { required: false, hidden: true };
  else if (!getStates(code) && !COUNTRY_LOCALE[code]?.state) {
    // No list on file: keep the field but don't force it (WC: free-text state).
    out.state = { required: false };
  }
  if ((COUNTRIES_WITHOUT_POSTCODE as readonly string[]).includes(code)) {
    out.postcode = { required: false, hidden: true };
  }
  for (const [field, override] of Object.entries(COUNTRY_LOCALE[code] ?? {}) as [
    AddressField,
    FieldLocale,
  ][]) {
    out[field] = { ...out[field], ...override };
  }
  return out;
}

/** Address fields for a country, merged and sorted by priority (WC checkout order). */
export function getAddressFields(country: string): AddressFieldConfig[] {
  const locale = getCountryLocale(country);
  return (Object.keys(DEFAULT_ADDRESS_FIELDS) as AddressField[])
    .map((key) => ({ ...DEFAULT_ADDRESS_FIELDS[key], ...locale[key], key }))
    .sort((a, b) => a.priority - b.priority);
}

/** Required (and visible) fields for a country. */
export function requiredAddressFields(country: string): AddressField[] {
  return getAddressFields(country)
    .filter((f) => f.required && !f.hidden)
    .map((f) => f.key);
}
