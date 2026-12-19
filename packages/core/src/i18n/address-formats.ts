import type { Address } from '@spacendigital/types';
import { COUNTRIES } from './countries.js';
import { stateName } from './states.js';

/**
 * Address formats (WC_Countries::get_address_formats / get_formatted_address).
 * Placeholders: {first_name} {last_name} {name} {company} {address_1}
 * {address_2} {city} {state} {state_code} {postcode} {country}, plus `_upper`
 * variants of each (e.g. {city_upper}).
 */

export const DEFAULT_ADDRESS_FORMAT =
  '{name}\n{company}\n{address_1}\n{address_2}\n{city}\n{state}\n{postcode}\n{country}';

const POSTCODE_FIRST = '{company}\n{name}\n{address_1}\n{address_2}\n{postcode} {city}\n{country}';

export const ADDRESS_FORMATS: Record<string, string> = {
  AU: '{name}\n{company}\n{address_1}\n{address_2}\n{city} {state} {postcode}\n{country}',
  AT: POSTCODE_FIRST,
  BE: POSTCODE_FIRST,
  CA: '{company}\n{name}\n{address_1}\n{address_2}\n{city} {state_code} {postcode}\n{country}',
  CH: POSTCODE_FIRST,
  CL: '{company}\n{name}\n{address_1}\n{address_2}\n{state}\n{postcode} {city}\n{country}',
  CN: '{country} {postcode}\n{state}, {city}, {address_2}, {address_1}\n{company}\n{name}',
  CZ: POSTCODE_FIRST,
  DE: POSTCODE_FIRST,
  DK: POSTCODE_FIRST,
  EE: POSTCODE_FIRST,
  ES: '{name}\n{company}\n{address_1}\n{address_2}\n{postcode} {city}\n{state}\n{country}',
  FI: POSTCODE_FIRST,
  FR: '{company}\n{name}\n{address_1}\n{address_2}\n{postcode} {city_upper}\n{country}',
  HK: '{company}\n{first_name} {last_name_upper}\n{address_1}\n{address_2}\n{city_upper}\n{state_upper}\n{country}',
  HU: '{last_name} {first_name}\n{company}\n{city}\n{address_1}\n{address_2}\n{postcode}\n{country}',
  IN: '{company}\n{name}\n{address_1}\n{address_2}\n{city} {postcode}\n{state}, {country}',
  IS: POSTCODE_FIRST,
  IT: '{company}\n{name}\n{address_1}\n{address_2}\n{postcode}\n{city}\n{state_upper}\n{country}',
  JM: '{name}\n{company}\n{address_1}\n{address_2}\n{city}\n{state}\n{postcode_upper}\n{country}',
  JP: '{postcode}\n{state} {city} {address_1}\n{address_2}\n{company}\n{last_name} {first_name}\n{country}',
  LI: POSTCODE_FIRST,
  NL: POSTCODE_FIRST,
  NO: POSTCODE_FIRST,
  NZ: '{name}\n{company}\n{address_1}\n{address_2}\n{city} {postcode}\n{country}',
  PL: POSTCODE_FIRST,
  PR: '{company}\n{name}\n{address_1} {address_2}\n{city} \n{country} {postcode}',
  PT: POSTCODE_FIRST,
  RS: POSTCODE_FIRST,
  SE: POSTCODE_FIRST,
  SI: POSTCODE_FIRST,
  SK: POSTCODE_FIRST,
  TR: '{name}\n{company}\n{address_1}\n{address_2}\n{postcode} {city} {state}\n{country}',
  UG: '{name}\n{company}\n{address_1}\n{address_2}\n{city}\n{state}, {country}',
  US: '{name}\n{company}\n{address_1}\n{address_2}\n{city}, {state_code} {postcode}\n{country}',
  VN: '{name}\n{company}\n{address_1}\n{city}\n{country}',
};

export interface FormatAddressOptions {
  /**
   * Store base country: WC omits the country line when the address is in the
   * base country (unless `forceCountry`).
   */
  baseCountry?: string;
  forceCountry?: boolean;
  /** Line separator (WC uses `<br/>` in HTML contexts). */
  separator?: string;
}

/** WC_Countries::get_formatted_address. */
export function formatAddress(
  address: Partial<Address>,
  options: FormatAddressOptions = {},
): string {
  const country = (address.country ?? '').toUpperCase();
  const format = ADDRESS_FORMATS[country] ?? DEFAULT_ADDRESS_FORMAT;
  const showCountry =
    options.forceCountry || !options.baseCountry || options.baseCountry.toUpperCase() !== country;
  const stateCode = address.state ?? '';
  const values: Record<string, string> = {
    first_name: address.firstName ?? '',
    last_name: address.lastName ?? '',
    name: [address.firstName, address.lastName].filter(Boolean).join(' '),
    company: address.company ?? '',
    address_1: address.address1 ?? '',
    address_2: address.address2 ?? '',
    city: address.city ?? '',
    state: country && stateCode ? stateName(country, stateCode) : stateCode,
    state_code: stateCode,
    postcode: address.postcode ?? '',
    country: showCountry && country ? (COUNTRIES[country] ?? country) : '',
  };
  const replaced = format.replace(
    /\{([a-z_0-9]+?)(_upper)?\}/g,
    (_m, key: string, upper?: string) => {
      const value = values[key] ?? '';
      return upper ? value.toUpperCase() : value;
    },
  );
  return replaced
    .split('\n')
    .map((line) =>
      line
        .replace(/\s+/g, ' ')
        .replace(/(,\s*)+,/g, ',')
        .replace(/^[\s,]+|[\s,]+$/g, ''),
    )
    .filter((line) => line !== '')
    .join(options.separator ?? '\n');
}
