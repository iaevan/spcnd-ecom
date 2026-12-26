/** Thin typed client over /api/v1 (same origin; Vite proxies in dev). */

const BASE = '/api/v1';

export class ApiError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
  ) {
    super(message);
  }
}

const TOKEN_KEY = 'spcnd_admin_token';

/**
 * Staff login token (POST /api/v1/auth/login). Kept in sessionStorage so it
 * ends with the tab and is sent as a bearer header — never a cookie, so the
 * admin API isn't exposed to cross-site requests.
 */
export const session = {
  get token(): string | null {
    return sessionStorage.getItem(TOKEN_KEY);
  },
  set(token: string): void {
    sessionStorage.setItem(TOKEN_KEY, token);
  },
  clear(): void {
    sessionStorage.removeItem(TOKEN_KEY);
  },
};

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  const headers: Record<string, string> = { 'Content-Type': 'application/json' };
  if (session.token) headers.Authorization = `Bearer ${session.token}`;
  const response = await fetch(`${BASE}${path}`, { ...init, headers });
  if (response.status === 401 && !path.startsWith('/auth/login')) {
    session.clear();
    if (!window.location.pathname.endsWith('/login')) {
      window.location.assign('/spcnd-admin/login');
    }
  }
  if (!response.ok) {
    const body = (await response.json().catch(() => ({}))) as { code?: string; message?: string };
    throw new ApiError(response.status, body.code ?? 'error', body.message ?? response.statusText);
  }
  return (await response.json()) as T;
}

export const api = {
  get: <T>(path: string) => request<T>(path),
  post: <T>(path: string, body: unknown) =>
    request<T>(path, { method: 'POST', body: JSON.stringify(body) }),
  put: <T>(path: string, body: unknown) =>
    request<T>(path, { method: 'PUT', body: JSON.stringify(body) }),
  del: <T>(path: string) => request<T>(path, { method: 'DELETE' }),
};

export interface StaffUser {
  id: number;
  email: string;
  displayName: string;
  role: 'customer' | 'shop_manager' | 'admin';
}

export const auth = {
  async login(email: string, password: string): Promise<StaffUser> {
    const result = await request<{ token: string; customer: StaffUser }>('/auth/login', {
      method: 'POST',
      body: JSON.stringify({ email, password }),
    });
    if (result.customer.role === 'customer') {
      await fetch(`${BASE}/auth/logout`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${result.token}` },
      });
      throw new ApiError(403, 'forbidden', 'This account is not a shop manager or administrator.');
    }
    session.set(result.token);
    return result.customer;
  },
  me: () => request<StaffUser>('/auth/me'),
  async logout(): Promise<void> {
    await request('/auth/logout', { method: 'POST' }).catch(() => undefined);
    session.clear();
  },
};

export interface ApiKeyRow {
  id: number;
  userId: number;
  description: string | null;
  permissions: 'read' | 'write' | 'read_write';
  truncatedKey: string;
  lastAccess: string | null;
}

// Row shapes as the v1 API returns them (drizzle rows).
export interface ProductRow {
  id: number;
  name: string;
  slug: string;
  sku: string | null;
  type: string;
  status: string;
  price: string | null;
  regularPrice: string | null;
  salePrice: string | null;
  stockStatus: string;
  stockQuantity: number | null;
  manageStock: boolean;
  totalSales: number;
}

export interface OrderRow {
  id: number;
  status: string;
  currency: string;
  total: string;
  totalTax: string;
  discountTotal: string;
  shippingTotal: string;
  dateCreated: string;
  datePaid: string | null;
  billingFirstName: string;
  billingLastName: string;
  billingEmail: string;
  paymentMethodTitle: string;
  customerNote: string | null;
  items?: OrderItemRow[];
  /** Detail only: the order's gateway can send the money back itself. */
  gatewayRefunds?: boolean;
}

export interface OrderItemRow {
  id: number;
  type: string;
  name: string;
  quantity: number | null;
  subtotal: string | null;
  total: string | null;
  totalTax: string | null;
}

export interface CustomerRow {
  id: number;
  email: string;
  firstName: string;
  lastName: string;
  displayName: string;
  role: string;
  orderCount: number;
  totalSpent: string;
  dateCreated: string;
}

export interface CouponRow {
  id: number;
  code: string;
  discountType: string;
  amount: string;
  usageCount: number;
  usageLimit: number | null;
  dateExpires: string | null;
}

export interface ReviewRow {
  id: number;
  productId: number;
  rating: number;
  content: string;
  status: string;
  authorName: string;
  verifiedOwner: boolean;
  dateCreated: string;
}

export interface RevenueReport {
  ordersCount: number;
  numItemsSold: number;
  grossSalesMinor: number;
  netRevenueMinor: number;
  taxesMinor: number;
  shippingMinor: number;
  refundsMinor: number;
  totalSalesMinor: number;
  avgOrderValueMinor: number;
  intervals: {
    date: string;
    ordersCount: number;
    grossSalesMinor: number;
    netRevenueMinor: number;
  }[];
}
