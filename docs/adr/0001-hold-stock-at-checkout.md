# Hold stock while an order is being paid

Stock is reduced once an order is paid, so two shoppers could both pay for the last item: the cart
checked stock when the item was added, and nothing checked it again. `OrderService.createFromCart`
now checks the stock and holds it in the transaction that writes the order. A hold ends when the
order's stock is reduced, when the order is cancelled or fails, or after `hold_stock_minutes`.

Holds are `order_meta` rows (`_stock_hold_product_{id}`, `_stock_hold_variation_{id}`) instead of a
table of their own. They live for minutes and disappear with their order, and this needs no
migration on three databases. The REST API leaves them out of `meta_data`.

We considered reducing stock when the order is created. That would fire the stock hooks for orders
nobody pays, and an abandoned order would keep its stock until a scheduled job ran.

An order paid after its hold has expired is still accepted, and can take the stock below zero, as it
could before. Refusing a payment the shopper has already made would be worse.
