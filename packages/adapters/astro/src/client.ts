/** What the components do in the shopper's browser. */

export { type PriceFormat, formatMinor } from '@spacendigital/types';

export interface AddToCart {
  productId: number;
  quantity?: number;
  variationId?: number;
  variation?: Record<string, string>;
}

/** Put something in the cart. Gives back why it didn't work, or null when it did. */
export async function addToCart(item: AddToCart): Promise<string | null> {
  const response = await fetch('/api/store/cart/items', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ quantity: 1, ...item }),
  }).catch(() => null);
  if (response?.ok) {
    window.dispatchEvent(new CustomEvent('spcnd:cart-updated'));
    return null;
  }
  const body = (await response?.json().catch(() => null)) as { message?: string } | null;
  return body?.message ?? 'That did not work. Please try again.';
}
