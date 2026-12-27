# @spacendigital/auth

Accounts, passwords, sessions, password resets and REST API keys.

```ts
import { createAuthPlugin, AUTH_SERVICE } from '@spacendigital/auth';
const core = await createSpcndCore({ db, plugins: [createAuthPlugin()] });
const auth = core.container.resolve(AUTH_SERVICE);
await auth.register({ email: 'owner@shop.test', password: '…', role: 'admin' });
const { token } = await auth.login('owner@shop.test', '…');
```

Passwords use PBKDF2-SHA256 through WebCrypto (600,000 iterations by default,
rehashed on login when the count rises). Workers stop at 100,000 iterations, so
`@spacendigital/cloudflare` passes its own `passwords` option, which uses scrypt.
Roles and capabilities follow WooCommerce (`manage_woocommerce` and friends).
API keys are `ck_` / `cs_` pairs shown once; both are stored only as SHA-256
hashes (unlike WC, which keeps the secret, see DECISIONS.md).

Part of [spcnd-ecom](../../README.md).
