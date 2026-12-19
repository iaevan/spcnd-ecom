# @spacendigital/compat-wc

The WooCommerce compatibility layer, for porting PHP plugins.

```ts
import { createWcCompat } from '@spacendigital/compat-wc';

const wc = createWcCompat(core.bus);
wc.addAction('woocommerce_new_order', (order) => notify(order.id));
wc.addFilter('woocommerce_product_get_price', (price, product) => price, 10);
```

It also provides `get_option` / `update_option` with WC option names and yes/no
values (`createOptionsShim`), `get_post_meta`-style meta access
(`createMetaShims`), and the serializers that give REST v3 its WooCommerce JSON
shapes. `tests/compat` checks 37 WC plugin behaviours through this layer.

Part of [spcnd-ecom](../../README.md).
