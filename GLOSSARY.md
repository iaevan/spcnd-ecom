# spcnd-ecom

A WooCommerce substitute for JavaScript apps: a commerce engine, its APIs, an admin and a storefront kit that behave like WooCommerce.

## Parity

**Parity baseline**:
The released WooCommerce version that spcnd-ecom is measured against.
_Avoid_: trunk, latest WooCommerce

**WooCommerce feature**:
A capability of the WooCommerce core plugin at the parity baseline. Features of WordPress itself and of WooCommerce.com services are not WooCommerce features.
_Avoid_: WordPress feature, extension feature

**Parity**:
Behaving like WooCommerce at the parity baseline: the same inputs give the same observable results (totals, statuses, emails, API responses, hook calls).
_Avoid_: feature parity (when it only means "a feature with that name exists")

**Parity test**:
A scenario run against both a real WooCommerce at the parity baseline and spcnd-ecom, whose results must match.
_Avoid_: compat test, smoke test

**Clean-room**:
Reimplementing WooCommerce from its observable behaviour and public interfaces only, never from its source code, markup, wording or translations.
_Avoid_: port, rewrite

## Shape

**Engine**:
The headless part of spcnd-ecom that owns commerce data, rules and calculations.
_Avoid_: backend, core (a package name, not the concept)

**Store API**:
The shopper-facing HTTP API, matching WooCommerce's Store API on the wire.
_Avoid_: storefront API, cart API

**REST API**:
The merchant- and integration-facing HTTP API, matching WooCommerce's REST API v3.
_Avoid_: admin API

**Storefront kit**:
Ready-made, individually replaceable components for every shopper-facing WooCommerce page and block, rendering only from engine data and form schemas.
_Avoid_: theme, templates, demo

**Slot**:
A named insertion point in a storefront kit component that stands in for a WooCommerce template hook.
_Avoid_: template hook (for spcnd's side)

**Form schema**:
The engine's description of a shopper form (checkout, address, account): its fields, labels, required and hidden flags, ordering and options such as countries and states, per country.
_Avoid_: form config, hardcoded fields

**Demo store**:
The example app that shows how to wire spcnd-ecom together; not a product and not the storefront kit.
_Avoid_: storefront

## Extensibility

**Hook**:
A named point where extensions observe or change engine behaviour; either an action or a filter.
_Avoid_: event (when meaning both kinds), callback

**Action**:
A hook that notifies extensions that something happened, without changing a value.

**Filter**:
A hook that passes a value through extensions, which may return a changed value.

**WooCommerce alias**:
The WooCommerce name of a hook (such as `woocommerce_checkout_fields`) that resolves to its spcnd hook.
_Avoid_: legacy name, compat name

## Moving stores

**Importer**:
The tool that copies a live WooCommerce store's data into spcnd-ecom.
_Avoid_: migration (that word means database schema migrations)
