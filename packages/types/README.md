# @spacendigital/types

Shared enums, branded id types and the `Money` value type.

`Money` stores amounts as integer minor units with 4 decimal places (like WC's
`DECIMAL(19,4)` columns), rounds half away from zero like PHP, and converts to
and from the database string form (`"12.3400"`). No floats touch money.

Part of [spcnd-ecom](../../README.md).
