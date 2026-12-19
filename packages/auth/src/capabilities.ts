import type { CustomerRole } from '@spacendigital/types';

/**
 * Roles & capabilities (comprehensive report §11.2): WC's customer /
 * shop_manager / administrator roles reduced to the capabilities the
 * spcnd-ecom surfaces check.
 */
export const CAPABILITIES = [
  'read',
  'view_admin_dashboard',
  'view_woocommerce_reports',
  'manage_woocommerce',
  'edit_products',
  'delete_products',
  'edit_shop_orders',
  'delete_shop_orders',
  'edit_shop_coupons',
  'delete_shop_coupons',
  'list_users',
  'edit_users',
  'delete_users',
  'promote_users',
  'moderate_comments',
  'manage_api_keys',
  'manage_webhooks',
  'manage_options',
] as const;
export type Capability = (typeof CAPABILITIES)[number];

const SHOP_MANAGER: Capability[] = [
  'read',
  'view_admin_dashboard',
  'view_woocommerce_reports',
  'manage_woocommerce',
  'edit_products',
  'delete_products',
  'edit_shop_orders',
  'delete_shop_orders',
  'edit_shop_coupons',
  'delete_shop_coupons',
  'list_users',
  'edit_users',
  'moderate_comments',
  'manage_api_keys',
  'manage_webhooks',
];

export const ROLE_CAPABILITIES: Record<CustomerRole, ReadonlySet<Capability>> = {
  customer: new Set<Capability>(['read']),
  shop_manager: new Set<Capability>(SHOP_MANAGER),
  admin: new Set<Capability>(CAPABILITIES),
};

export function can(role: CustomerRole | null | undefined, capability: Capability): boolean {
  if (!role) return false;
  return ROLE_CAPABILITIES[role]?.has(capability) ?? false;
}

/** Roles allowed into the admin SPA / admin REST surfaces. */
export function isStaff(role: CustomerRole | null | undefined): boolean {
  return can(role, 'manage_woocommerce');
}
