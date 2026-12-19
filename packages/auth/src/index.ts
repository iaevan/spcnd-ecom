import { CUSTOMER_SERVICE, SPCND_DB } from '@spacendigital/core';
import { createToken, defineSpcndPlugin } from '@spacendigital/plugin-system';
import { AuthService, type AuthServiceDeps } from './auth-service.js';

export * from './auth-service.js';
export * from './capabilities.js';
export * from './passwords.js';

/** DI token: resolve the AuthService from an app container. */
export const AUTH_SERVICE = createToken<AuthService>('AuthService');

export type AuthPluginOptions = Omit<AuthServiceDeps, 'db' | 'bus' | 'customers'>;

/** Plugin factory: registers AuthService with custom options. */
export function createAuthPlugin(options: AuthPluginOptions = {}) {
  return defineSpcndPlugin({
    id: 'spacendigital/auth',
    version: '0.1.0',
    setup({ bus, container }) {
      container.registerFactory(
        AUTH_SERVICE,
        (c) =>
          new AuthService({
            ...options,
            db: c.resolve(SPCND_DB),
            customers: c.resolve(CUSTOMER_SERVICE),
            bus,
          }),
      );
    },
  });
}

/** Default auth plugin (PBKDF2 600k iterations, 14-day login sessions). */
export const AuthPlugin = createAuthPlugin();

export default AuthPlugin;
