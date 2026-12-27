import { type Capability, can } from '@spacendigital/auth';
import { SpcndError } from '@spacendigital/core';
import type { Context } from 'hono';
import { principalOf } from './auth.js';
import type { ApiEnv } from './shared.js';

/**
 * Who may change whose account. A shop manager looks after customers. Only
 * someone who may promote users (an admin) gives out roles or touches staff:
 * with a new password or email address, a manager could take over an admin.
 */

function callerCan(c: Context<ApiEnv>, capability: Capability): boolean {
  const caller = principalOf(c);
  // No caller at all: the login is switched off (devTrustAll).
  return !caller || can(caller.customer.role, capability);
}

function refuse(message: string): never {
  throw new SpcndError(message, 'woocommerce_rest_forbidden', 403);
}

/** `role` is what the request asks for, if anything. */
export function assertMayCreateAccount(c: Context<ApiEnv>, role?: string): void {
  if (role && role !== 'customer' && !callerCan(c, 'promote_users')) {
    refuse('Only an admin can add staff.');
  }
}

export async function assertMayEditAccount(
  c: Context<ApiEnv>,
  id: number,
  role?: string,
): Promise<void> {
  if (callerCan(c, 'promote_users')) return;
  const account = await c.get('core').customers.get(id);
  if (role && role !== account.role) refuse('Only an admin can change a role.');
  if (account.role !== 'customer' && account.id !== principalOf(c)?.customer.id) {
    refuse('Only an admin can change the account of staff.');
  }
}

export function assertMayDeleteAccount(c: Context<ApiEnv>): void {
  if (!callerCan(c, 'delete_users')) refuse('Only an admin can delete accounts.');
}
