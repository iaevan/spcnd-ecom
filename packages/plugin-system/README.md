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

Part of [spcnd-ecom](../../README.md).
