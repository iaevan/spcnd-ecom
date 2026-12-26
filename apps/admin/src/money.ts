import { type PriceFormat, formatMinor, formatPrice, inCurrency } from '@spacendigital/types';
import { useQuery } from '@tanstack/react-query';
import { api } from './api.js';

/** Writes amounts the way the shop does. They stay empty until its currency is known. */
export function useMoney() {
  const { data: format } = useQuery({
    queryKey: ['currency'],
    queryFn: () => api.get<PriceFormat>('/data/currencies/current'),
  });
  return {
    /** Integer minor units, as reports give them. */
    minor: (amount: number) => (format ? formatMinor(amount, format) : ''),
    /** A stored amount. An order's needs its currency, which may be an older one. */
    price: (amount: string | null, currency = format?.currency) =>
      format && currency ? formatPrice(amount, inCurrency(format, currency)) || '—' : '',
  };
}
