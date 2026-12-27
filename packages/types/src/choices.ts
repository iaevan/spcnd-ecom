/**
 * Choosing a variation: the shapes a shop gets from the engine and the rules
 * an option picker needs. Free of Node and of the engine, so that a page can
 * use them in the browser.
 */

/** Something a shopper chooses, such as Size, with its values in shop order. */
export interface ProductOption {
  name: string;
  values: string[];
}

/** Option name to value. In a variation, an empty value means any. */
export type ChosenValues = Record<string, string>;

/** One variation as a shopper sees it. */
export interface VariationChoice {
  id: number;
  attributes: ChosenValues;
  price: string;
  regularPrice: string | null;
  onSale: boolean;
  imageId: number | null;
  /** Whether there is one to buy right now. */
  available: boolean;
}

export interface ProductChoices {
  options: ProductOption[];
  variations: VariationChoice[];
  /** The values that start out chosen. */
  selected: ChosenValues;
}

function fits(variation: VariationChoice, chosen: ChosenValues): boolean {
  return Object.entries(chosen).every(
    ([name, value]) => !variation.attributes[name] || variation.attributes[name] === value,
  );
}

/** The variation for these values; none until every option has one. */
export function findVariation(
  { options, variations }: ProductChoices,
  chosen: ChosenValues,
): VariationChoice | undefined {
  if (!options.every(({ name }) => chosen[name])) return undefined;
  const matching = variations.filter((v) => fits(v, chosen));
  return matching.find((v) => options.every((o) => v.attributes[o.name])) ?? matching[0];
}

/** Whether there is anything to buy with this value and the others chosen so far. */
export function canChoose(
  { variations }: ProductChoices,
  chosen: ChosenValues,
  name: string,
  value: string,
): boolean {
  return variations.some((v) => v.available && fits(v, { ...chosen, [name]: value }));
}
