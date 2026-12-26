# @spacendigital/plugin-system

The typed event bus, DI container and plugin contract.

```ts
import { cartCalculateFees, defineSpcndPlugin } from 'spcnd-ecom';

export default defineSpcndPlugin({
  id: 'acme/gift-wrap',
  version: '1.0.0',
  setup({ bus }) {
    bus.on(cartCalculateFees, ({ fees }) => fees.addFee({ name: 'Gift wrap', amountMinor: 25000 }));
  },
});
```

Handlers run by priority (lower first), filters chain their return values, and
`bus.alias()` maps another name (such as a WooCommerce hook) onto the same
pipeline. Plugins declare `requires` and are set up in dependency order.
`./discover` scans `node_modules` for plugins when a store opts in.

## API routes of your own

```ts
import { addRoutes, createRouter, defineSpcndPlugin, shopperOf } from 'spcnd-ecom';

export default defineSpcndPlugin({
  id: 'acme/gift-notes',
  version: '1.0.0',
  setup(host) {
    const staff = createRouter().get('/', async (c) => c.json(await list(c.get('core').db)));
    const store = createRouter().post('/', async (c) => {
      const { cartId, customerId } = await shopperOf(c);
      return c.json(await save(cartId, customerId, await c.req.json()), 201);
    });
    addRoutes(host, 'gift-notes', { staff, store });
  },
});
```

`staff` answers under `/api/v1/gift-notes`, for staff logins and API keys only. `store` answers under
`/api/store/gift-notes`, for everyone. A visitor gets a cookie only when `shopperOf` is called, so
leave it out where an answer is the same for all. A name that is taken stops the shop from starting.

Part of [spcnd-ecom](../../README.md).
