import type { ProductAttributeData, ProductOption } from '@spacendigital/types';
import type { NewProductVariation, Product, ProductVariation } from '../entities.js';
import { NotFoundError, SpcndError } from '../errors.js';

/**
 * What to save on one variation. It is found by `id`, or else by the values in
 * `attributes`. With both, the variation gets those values: that is how a
 * value or an option is renamed without losing its stock.
 */
export type VariationInput = Partial<Omit<NewProductVariation, 'productId' | 'price'>>;

/** Variations a single save may add. */
export const MAX_NEW_VARIATIONS = 100;

interface Write {
  /** The variation to change; a new one when absent. */
  existing?: ProductVariation;
  fields: VariationInput;
}

export interface VariationPlan {
  write: Write[];
  remove: ProductVariation[];
}

type Values = Record<string, string>;

/** The options in a product's attributes; the other attributes are facts about it. */
export function optionsOf(product: Pick<Product, 'attributes'>): ProductOption[] {
  return attributesOf(product)
    .filter((a) => a.variation && a.options.length > 0)
    .map((a) => ({ name: a.name, values: a.options }));
}

function attributesOf(product: Pick<Product, 'attributes'>): ProductAttributeData[] {
  return (product.attributes ?? []) as ProductAttributeData[];
}

/** The product's attributes with these options first and its facts after them. */
export function withOptions(
  product: Pick<Product, 'attributes'>,
  options: ProductOption[],
): ProductAttributeData[] {
  const current = attributesOf(product);
  const facts = current.filter((a) => !a.variation);
  const asAttributes = options.map(({ name, values }) => {
    const known = current.find((a) => a.variation && a.name === name);
    return {
      id: known?.id ?? 0,
      name,
      visible: known?.visible ?? true,
      variation: true,
      options: values,
    };
  });
  return [...asAttributes, ...facts].map((a, position) => ({ ...a, position }));
}

/** Trimmed options, or an error that says which one can't be used. */
export function checkOptions(options: ProductOption[]): ProductOption[] {
  const refuse = (message: string) => new SpcndError(message, 'product_invalid_options');
  const twice = (words: string[]) => {
    const seen = new Set<string>();
    return words.find((w) => seen.size === seen.add(w.toLowerCase()).size);
  };
  const clean = options.map((option) => ({
    name: String(option.name ?? '').trim(),
    values: (option.values ?? []).map((v) => String(v).trim()).filter(Boolean),
  }));
  for (const { name, values } of clean) {
    if (!name) throw refuse('Every option needs a name.');
    if (values.length === 0) throw refuse(`"${name}" needs at least one value.`);
    const again = twice(values);
    if (again) throw refuse(`"${again}" is in "${name}" twice.`);
  }
  const again = twice(clean.map((o) => o.name));
  if (again) throw refuse(`The option "${again}" is there twice.`);
  return clean;
}

/**
 * Works out which variations to keep, add and take away so that there is one
 * for every combination of the options.
 */
export function planVariations(
  product: Product,
  options: ProductOption[],
  existing: ProductVariation[],
  inputs: VariationInput[],
): VariationPlan {
  const combinations = combine(options, existing.length);
  const byId = new Map<number, VariationInput>();
  const byValues = new Map<string, VariationInput>();
  const keyOf = (values: Values) => JSON.stringify(options.map((o) => values[o.name]));

  for (const input of inputs) {
    if (input.id !== undefined) {
      if (!existing.some((row) => row.id === input.id)) {
        throw new NotFoundError('ProductVariation', input.id);
      }
      byId.set(input.id, input);
    }
    const values = input.attributes;
    if (!values) {
      if (input.id === undefined) {
        throw new SpcndError(
          'A variation needs its id or its values.',
          'product_invalid_variation',
        );
      }
      continue;
    }
    for (const { name, values: allowed } of options) {
      const value = values[name];
      // Empty means "any", which only a variation that is already there can say.
      if (value === '' && input.id !== undefined) continue;
      if (value === undefined || !allowed.includes(value)) {
        throw new SpcndError(
          `"${value ?? ''}" is not one of the values of "${name}".`,
          'product_invalid_variation',
        );
      }
    }
    if (input.id === undefined) byValues.set(keyOf(values), input);
  }

  const rows = existing.map((row) => {
    const own = byId.get(row.id)?.attributes ?? row.attributes ?? {};
    // A variation from before an option was added gets that option's first value.
    const values: Values = {};
    for (const o of options) values[o.name] = own[o.name] ?? (o.values[0] as string);
    return { row, values, kept: false };
  });

  const write: Write[] = [];
  let added = 0;
  combinations.forEach((values, sortOrder) => {
    const key = keyOf(values);
    const match = rows.find((r) => !r.kept && keyOf(r.values) === key);
    const input = (match && byId.get(match.row.id)) ?? byValues.get(key);
    const { id: _id, ...fields } = input ?? {};
    if (match) {
      match.kept = true;
      write.push({ existing: match.row, fields: { ...fields, attributes: values, sortOrder } });
      return;
    }
    const any = rows.filter((r) => coversMany(r.values) && covers(r.values, values));
    for (const r of any) r.kept = true;
    if (any.length > 0) return;
    added++;
    const like = nearest(rows, values)?.row;
    write.push({
      fields: { ...startingPoint(product, like), ...fields, attributes: values, sortOrder },
    });
  });
  for (const { row, kept, values } of rows) {
    const input = byId.get(row.id);
    if (!kept || !input || !coversMany(values)) continue;
    const { id: _id, ...fields } = input;
    write.push({ existing: row, fields });
  }
  if (added > MAX_NEW_VARIATIONS) throw tooMany(combinations.length);
  return { write, remove: rows.filter((r) => !r.kept).map((r) => r.row) };
}

function tooMany(combinations: number) {
  return new SpcndError(
    `These options make ${combinations} variations. Add at most ${MAX_NEW_VARIATIONS} at a time.`,
    'product_too_many_variations',
  );
}

function combine(options: ProductOption[], existing: number): Values[] {
  const total = options.reduce((n, o) => n * o.values.length, 1);
  if (total > existing + MAX_NEW_VARIATIONS) throw tooMany(total);
  return options.reduce<Values[]>(
    (all, { name, values }) => all.flatMap((c) => values.map((value) => ({ ...c, [name]: value }))),
    [{}],
  );
}

const coversMany = (values: Values) => Object.values(values).includes('');
const covers = (values: Values, wanted: Values) =>
  Object.entries(wanted).every(([name, value]) => values[name] === '' || values[name] === value);

/** The variation that shares the most values: a new Black / M is like Black / L. */
function nearest<T extends { values: Values }>(rows: T[], wanted: Values): T | undefined {
  const shared = (row: T) =>
    Object.entries(wanted).filter(([name, value]) => row.values[name] === value).length;
  return rows.reduce<T | undefined>(
    (best, row) => (!best || shared(row) > shared(best) ? row : best),
    undefined,
  );
}

/** What a new variation starts with, from its neighbour or from the product it was. */
function startingPoint(product: Product, like: ProductVariation | undefined): VariationInput {
  const from = like ?? product;
  return {
    regularPrice: from.regularPrice,
    salePrice: from.salePrice,
    dateOnSaleFrom: from.dateOnSaleFrom,
    dateOnSaleTo: from.dateOnSaleTo,
    virtual: from.virtual,
    downloadable: from.downloadable,
    taxStatus: from.taxStatus,
    cost: like?.cost ?? null,
    lowStockAmount: like?.lowStockAmount ?? null,
    manageStock: like?.manageStock ?? 'parent',
    // Its own count starts at nothing: the neighbour's stock isn't this one's.
    stockQuantity: like?.manageStock === 'yes' ? 0 : null,
    backorders: like?.backorders ?? null,
  };
}
