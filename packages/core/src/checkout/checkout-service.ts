import type { SpcndDb } from '@spacendigital/db';
import type { TypedBus } from '@spacendigital/plugin-system';
import { type Address, Money, formatMinor } from '@spacendigital/types';
import type { CalculatedCart, CartService } from '../cart/cart-service.js';
import type { CouponService } from '../coupons/coupon-service.js';
import type { CustomerService } from '../customers/customer-service.js';
import type { Customer, Order } from '../entities.js';
import { CheckoutError } from '../errors.js';
import {
  checkoutAfterValidation,
  checkoutBeforeProcess,
  checkoutCreateOrder,
  checkoutInit,
  checkoutOrderCreated,
  checkoutOrderException,
  checkoutOrderProcessed,
  checkoutProcess,
  checkoutUpdateCustomer,
  checkoutUpdateOrderMeta,
  filterCheckoutCustomerId,
  filterCheckoutPostedData,
  filterCheckoutRegistrationEnabled,
  filterCheckoutRegistrationRequired,
  filterPaymentSuccessfulResult,
} from '../events.js';
import { COUNTRIES } from '../i18n/countries.js';
import { type AddressField, getAddressFields } from '../i18n/country-locale.js';
import { isValidPostcode } from '../i18n/postcodes.js';
import { getStates, normalizeState } from '../i18n/states.js';
import type { OrderService } from '../orders/order-service.js';
import type {
  PaymentService,
  SessionStore,
  ShippingService,
  TaxLocation,
} from '../services/interfaces.js';
import type { SettingsService } from '../settings/service.js';

/** Posted checkout data (WC get_posted_data shape, camel-cased). */
export interface CheckoutData {
  billing: Partial<Address>;
  shipping?: Partial<Address>;
  shipToDifferentAddress?: boolean;
  paymentMethod?: string;
  shippingRateId?: string;
  /** The total the shopper saw, in minor units. The order is refused when it has changed. */
  totalMinor?: number;
  customerNote?: string;
  createAccount?: boolean;
  /** Saved payment method (payment_tokens id) to charge. */
  paymentTokenId?: number;
  /** Save the payment method used for future purchases. */
  savePaymentMethod?: boolean;
  /** Gateway-specific posted fields (e.g. Stripe payment method id). */
  paymentFields?: Record<string, unknown>;
  termsAccepted?: boolean;
  customerIpAddress?: string;
  customerUserAgent?: string;
  [key: string]: unknown;
}

export interface CheckoutResult {
  result: 'success';
  orderId: number;
  orderKey: string;
  order: Order;
  redirect: string;
  /**
   * Off-site payment step returned by the gateway (e.g. a PayPal approval
   * URL or Stripe client secret page); send the shopper here instead of
   * `redirect` when set.
   */
  paymentRedirect?: string;
  /** Gateway data the client needs to finish payment (e.g. Stripe client secret). */
  paymentData?: Record<string, unknown>;
  /** Coupons dropped during final calculation (no longer valid). */
  removedCoupons: string[];
}

interface Deps {
  db: SpcndDb;
  bus: TypedBus;
  settings: SettingsService;
  sessions: SessionStore;
  cart: CartService;
  orders: OrderService;
  customers: CustomerService;
  coupons: CouponService;
  shipping?: ShippingService;
  /** Resolved from the container after plugin setup (PaymentsPlugin). */
  payments?: PaymentService;
}

const AWAITING_SUFFIX = ':order_awaiting_payment';

/**
 * WC_Checkout port (core-architecture report §7): posted-data validation,
 * customer processing, order creation from the calculated cart with
 * cart-hash resume, and order finalization.
 *
 * Orders that need payment go to the PaymentService gateway chosen at
 * checkout (offline gateways, Stripe, PayPal, …); free orders and checkouts
 * without a PaymentService finalize through the no-payment path.
 */
export class CheckoutService {
  constructor(private readonly deps: Deps) {}

  async init(cartId: string): Promise<void> {
    await this.deps.bus.emit(checkoutInit, { cartId });
  }

  /** `woocommerce_enable_guest_checkout` inverted, filterable. */
  async isRegistrationRequired(): Promise<boolean> {
    const allowGuest = await this.deps.settings.getBool('enable_guest_checkout');
    return this.deps.bus.applyFilters(filterCheckoutRegistrationRequired, !allowGuest);
  }

  async isRegistrationEnabled(): Promise<boolean> {
    const enabled = await this.deps.settings.getBool('enable_signup_and_login_from_checkout');
    return this.deps.bus.applyFilters(filterCheckoutRegistrationEnabled, enabled);
  }

  /**
   * What an order to this address would cost, and the ways to ship it there. It
   * takes the same steps as `processCheckout`, so the two can't disagree.
   */
  async preview(
    cartId: string,
    rawData: CheckoutData,
    sessionCustomer?: Customer | null,
  ): Promise<{ cart: CalculatedCart; shippingProblem: string | null }> {
    const data = await this.prepare(cartId, rawData);
    const cart = await this.calculate(cartId, data, sessionCustomer);
    return { cart, shippingProblem: await this.shippingProblem(data, cart) };
  }

  /**
   * §7 process_checkout. Throws CheckoutError with every validation message
   * joined when validation fails; returns the successful result otherwise.
   */
  async processCheckout(
    cartId: string,
    rawData: CheckoutData,
    sessionCustomer?: Customer | null,
  ): Promise<CheckoutResult> {
    const { bus, cart } = this.deps;
    await bus.emit(checkoutBeforeProcess, { cartId });
    await bus.emit(checkoutProcess, { cartId });

    if (await cart.isEmpty(cartId)) {
      throw new CheckoutError(
        'Sorry, your session has expired. Please return to the shop and try again.',
        'checkout_session_expired',
      );
    }

    const data = await this.prepare(cartId, rawData);

    // A first calculation drives validation (shipping needs, payment needs).
    const preliminary = await this.calculate(cartId, data, sessionCustomer);

    const errors = await this.validate(data, preliminary);
    await bus.emit(checkoutAfterValidation, { data: data as Record<string, unknown>, errors });
    if (errors.length > 0) {
      throw new CheckoutError(errors.join(' '), 'checkout_validation_failed');
    }

    const customer = await this.processCustomer(data, sessionCustomer ?? null);
    const customerId = await bus.applyFilters(filterCheckoutCustomerId, customer?.id ?? null);

    const calculated = await this.calculate(cartId, data, customer ?? sessionCustomer);

    // Tentative coupon holds for limited coupons while the order is written
    // (released after processing; real usage lands via status events).
    const holdKeys: string[] = [];
    for (const coupon of calculated.coupons) {
      if (coupon.usageLimit !== null && coupon.usageLimit > 0) {
        holdKeys.push(await this.deps.coupons.holdUsage(coupon.id));
      }
    }

    let order: Order;
    try {
      const awaitingRaw = await this.deps.sessions.get(`${cartId}${AWAITING_SUFFIX}`);
      const resumeOrderId = Number((awaitingRaw as { orderId?: number } | undefined)?.orderId ?? 0);
      order = await this.deps.orders.createFromCart(calculated, {
        resumeOrderId: resumeOrderId > 0 ? resumeOrderId : undefined,
        customerId,
        billing: data.billing,
        shipping: preliminaryNeedsShipping(calculated) ? data.shipping : {},
        paymentMethod: data.paymentMethod ?? '',
        paymentMethodTitle: data.paymentMethod ?? '',
        customerNote: data.customerNote,
        createdVia: 'checkout',
        customerIpAddress: data.customerIpAddress,
        customerUserAgent: data.customerUserAgent,
        pricesIncludeTax: await this.deps.settings.getBool('prices_include_tax'),
      });
      await bus.emit(checkoutCreateOrder, { order, data: data as Record<string, unknown> });
      await bus.emit(checkoutUpdateOrderMeta, {
        orderId: order.id,
        data: data as Record<string, unknown>,
      });
      await bus.emit(checkoutOrderCreated, order);
    } catch (error) {
      for (const key of holdKeys) await this.deps.coupons.releaseHold(key);
      await bus.emit(checkoutOrderException, { error });
      throw error;
    }

    await this.deps.sessions.set(`${cartId}${AWAITING_SUFFIX}`, { orderId: order.id }, 60 * 60);
    await bus.emit(checkoutOrderProcessed, {
      orderId: order.id,
      postedData: data as Record<string, unknown>,
      order,
    });

    try {
      const payments = this.deps.payments;
      const needsPayment = calculated.needsPayment && Money.fromDb(order.total).isPositive();
      if (needsPayment && payments && data.paymentMethod) {
        const result = await this.processOrderPayment(cartId, order, data, customerId);
        return { ...result, removedCoupons: calculated.removedCoupons };
      }
      const result = await this.processOrderWithoutPayment(cartId, order);
      return { ...result, removedCoupons: calculated.removedCoupons };
    } finally {
      for (const key of holdKeys) await this.deps.coupons.releaseHold(key);
    }
  }

  /**
   * §7 process_order_payment: hand the order to the chosen gateway. A failed
   * charge throws (order stays pending and is resumed on the next attempt);
   * a pending result keeps the cart so the shopper can return to it.
   */
  private async processOrderPayment(
    cartId: string,
    order: Order,
    data: CheckoutData,
    customerId: number | null,
  ): Promise<Omit<CheckoutResult, 'removedCoupons'>> {
    const { bus, orders, cart, sessions, settings } = this.deps;
    const payments = this.deps.payments as PaymentService;
    const storeUrl = (await settings.getString('store_url')).replace(/\/$/, '');
    const thankYou = `${storeUrl}/checkout/order-received/${order.id}/?key=${order.orderKey}`;
    const payment = await payments.processPayment(data.paymentMethod as string, order, {
      customerId,
      paymentTokenId: data.paymentTokenId,
      savePaymentMethod: data.savePaymentMethod === true,
      fields: data.paymentFields,
      returnUrl: thankYou,
      cancelUrl: `${storeUrl}/checkout`,
    });
    if (payment.result !== 'success') {
      throw new CheckoutError(
        payment.message || 'There was a problem processing your payment. Please try again.',
        'payment_failed',
      );
    }
    if (!payment.pending) {
      await cart.emptyCart(cartId);
      await sessions.destroy(`${cartId}${AWAITING_SUFFIX}`);
    }
    const fresh = await orders.get(order.id);
    const filtered = (await bus.applyFilters(
      filterPaymentSuccessfulResult,
      { result: 'success', redirect: payment.redirect ?? thankYou } as Record<string, unknown>,
      fresh.id,
    )) as { result: 'success'; redirect: string };
    return {
      result: 'success',
      orderId: fresh.id,
      orderKey: fresh.orderKey,
      order: fresh,
      redirect: thankYou,
      paymentRedirect: payment.redirect ? filtered.redirect : undefined,
      paymentData: payment.data,
    };
  }

  /** §7 process_order_without_payment: payment_complete, empty cart, redirect. */
  private async processOrderWithoutPayment(
    cartId: string,
    order: Order,
  ): Promise<Omit<CheckoutResult, 'removedCoupons'>> {
    const { bus, orders, cart, sessions, settings } = this.deps;
    await orders.paymentComplete(order.id);
    await cart.emptyCart(cartId);
    await sessions.destroy(`${cartId}${AWAITING_SUFFIX}`);
    const fresh = await orders.get(order.id);
    const storeUrl = await settings.getString('store_url');
    const redirect = `${storeUrl.replace(/\/$/, '')}/checkout/order-received/${fresh.id}/?key=${fresh.orderKey}`;
    const filtered = (await bus.applyFilters(
      filterPaymentSuccessfulResult,
      { result: 'success', redirect } as Record<string, unknown>,
      fresh.id,
    )) as { result: 'success'; redirect: string };
    return {
      result: 'success',
      orderId: fresh.id,
      orderKey: fresh.orderKey,
      order: fresh,
      redirect: filtered.redirect,
    };
  }

  /** §7 process_customer: create the account when required/requested. */
  private async processCustomer(
    data: CheckoutData,
    sessionCustomer: Customer | null,
  ): Promise<Customer | null> {
    const { bus, customers } = this.deps;
    let customer = sessionCustomer;
    const registrationRequired = await this.isRegistrationRequired();
    const wantsAccount = data.createAccount === true && (await this.isRegistrationEnabled());
    if (!customer && (registrationRequired || wantsAccount)) {
      const email = data.billing.email ?? '';
      const existing = await customers.findByEmail(email);
      if (existing) {
        throw new CheckoutError(
          'An account is already registered with your email address. Please log in.',
          'registration-error-email-exists',
        );
      }
      customer = await customers.registerFromGuest({
        email,
        firstName: data.billing.firstName,
        lastName: data.billing.lastName,
        billing: data.billing,
        shipping: data.shipping,
      });
    }
    if (customer) {
      customer = await customers.update(customer.id, {
        billing: data.billing,
        shipping: data.shipping,
      });
      await bus.emit(checkoutUpdateCustomer, { customer, data: data as Record<string, unknown> });
    }
    return customer;
  }

  // --- Validation (§7 validate_checkout / validate_posted_data) ------------

  private async validate(data: CheckoutData, calculated: CalculatedCart): Promise<string[]> {
    const { settings } = this.deps;
    const errors: string[] = [];
    const billing = data.billing;

    errors.push(...this.validateAddressFields('Billing', billing as Partial<Address>));

    if (billing.country && !COUNTRIES[billing.country]) {
      errors.push(`'${billing.country}' is not a valid country code.`);
    }
    const allowed = await settings.getString('allowed_countries');
    if (billing.country && allowed === 'specific') {
      const list = await settings.getJson<string[]>('specific_allowed_countries');
      if (Array.isArray(list) && list.length > 0 && !list.includes(billing.country)) {
        errors.push(`Sorry, we do not sell to ${COUNTRIES[billing.country] ?? billing.country}.`);
      }
    }

    if (!billing.email || !isEmail(billing.email)) {
      errors.push('A valid billing email address is required.');
    }
    if (billing.phone && !isPhone(billing.phone)) {
      errors.push('The provided billing phone number is not valid.');
    }
    if (calculated.needsShipping) {
      const shipping = data.shipping ?? {};
      if (!shipping.country) errors.push('Shipping country is a required field.');
      else if (!COUNTRIES[shipping.country]) {
        errors.push(`'${shipping.country}' is not a valid shipping country code.`);
      } else {
        const shipTo = await settings.getString('ship_to_countries');
        const effective = shipTo === '' ? allowed : shipTo;
        if (effective === 'specific') {
          const key = shipTo === '' ? 'specific_allowed_countries' : 'specific_ship_to_countries';
          const list = await settings.getJson<string[]>(key);
          if (Array.isArray(list) && list.length > 0 && !list.includes(shipping.country)) {
            errors.push(
              `Sorry, we do not ship to ${COUNTRIES[shipping.country] ?? shipping.country}.`,
            );
          }
        }
        errors.push(...this.validateAddressFields('Shipping', shipping as Partial<Address>, true));
      }
      const problem = await this.shippingProblem(data, calculated);
      const { shippingRates } = calculated;
      if (problem) errors.push(problem);
      else if (
        data.shippingRateId &&
        shippingRates.length > 0 &&
        !shippingRates.some((rate) => rate.rateId === data.shippingRateId)
      ) {
        errors.push('Please choose how to ship your order.');
      }
    }
    const { totalMinor } = calculated.totals;
    if (data.totalMinor !== undefined && data.totalMinor !== totalMinor) {
      const total = formatMinor(totalMinor, await settings.priceFormat());
      errors.push(`The total has changed to ${total}. Please check it before you order.`);
    }

    const termsPageId = await settings.getInt('checkout_terms_page_id');
    if (termsPageId > 0 && data.termsAccepted !== true) {
      errors.push('Please read and accept the terms and conditions to proceed with your order.');
    }

    if (calculated.needsPayment && !data.paymentMethod) {
      errors.push('Please select a payment method.');
    } else if (calculated.needsPayment && data.paymentMethod && this.deps.payments) {
      const available = await this.deps.payments.availableGateways();
      if (!available.some((g) => g.id === data.paymentMethod)) {
        errors.push('Invalid payment method.');
      }
    }
    return errors;
  }

  /**
   * Per-country required fields, state lists and postcode formats
   * (WC_Checkout::validate_posted_data with get_country_locale). Normalises a
   * state name to its code in place, like WC.
   */
  private validateAddressFields(
    prefix: 'Billing' | 'Shipping',
    address: Partial<Address>,
    skipCountryCheck = false,
  ): string[] {
    const errors: string[] = [];
    const country = (address.country ?? '').toUpperCase();
    const fields = getAddressFields(country || 'US');
    for (const field of fields) {
      if (!field.required || field.hidden) continue;
      if (skipCountryCheck && field.key === 'country') continue;
      const key = ADDRESS_FIELD_KEYS[field.key];
      if (!address[key]) errors.push(`${prefix} ${field.label} is a required field.`);
    }
    if (country && address.state) {
      const normalized = normalizeState(country, address.state);
      const stateField = fields.find((f) => f.key === 'state');
      if (normalized === undefined) {
        errors.push(
          `${prefix} ${stateField?.label ?? 'State'} is not valid. Please enter one of the following: ${Object.values(getStates(country) ?? {}).join(', ')}`,
        );
      } else {
        address.state = normalized;
      }
    }
    if (country && address.postcode && !isValidPostcode(address.postcode, country)) {
      const label = fields.find((f) => f.key === 'postcode')?.label ?? 'Postcode / ZIP';
      errors.push(`${prefix} ${label} is not a valid postcode / ZIP.`);
    }
    return errors;
  }

  /** The posted data, with an address to ship to and the chosen way to ship put in the cart. */
  private async prepare(cartId: string, rawData: CheckoutData): Promise<CheckoutData> {
    const data = (await this.deps.bus.applyFilters(
      filterCheckoutPostedData,
      rawData as Record<string, unknown>,
    )) as CheckoutData;
    if (!data.shipToDifferentAddress || !data.shipping) data.shipping = { ...data.billing };
    // "California" is "CA" to the shipping zones and the tax rates.
    for (const address of [data.billing, data.shipping]) {
      const { country, state } = address;
      if (country && state) address.state = normalizeState(country, state) ?? state;
    }
    if (data.shippingRateId) {
      await this.deps.cart.setChosenShippingRate(cartId, data.shippingRateId);
    }
    return data;
  }

  private async calculate(
    cartId: string,
    data: CheckoutData,
    customer: Customer | null | undefined,
  ): Promise<CalculatedCart> {
    return this.deps.cart.calculate(
      cartId,
      { destination: this.toAddress(data.shipping), taxLocation: await this.taxLocation(data) },
      this.customerContext(customer, data),
    );
  }

  /** Why the cart can't be shipped to the address, or null when it can. */
  private async shippingProblem(data: CheckoutData, cart: CalculatedCart): Promise<string | null> {
    const { shipping } = this.deps;
    if (!shipping || !cart.needsShipping || !data.shipping?.country) return null;
    if (cart.shippingRates.length > 0) return null;
    // A shop that hasn't set up shipping takes every order, as in WooCommerce.
    if (shipping.hasMethods && !(await shipping.hasMethods())) return null;
    return 'Sorry, there is no way to ship to this address.';
  }

  private async taxLocation(data: CheckoutData): Promise<TaxLocation> {
    const basedOn = await this.deps.settings.getString('tax_based_on');
    const source = basedOn === 'billing' ? data.billing : (data.shipping ?? data.billing);
    if (basedOn === 'base') return this.deps.settings.baseLocation();
    return {
      country: source.country ?? '',
      state: source.state ?? '',
      postcode: source.postcode ?? '',
      city: source.city ?? '',
    };
  }

  private customerContext(
    customer: Customer | null | undefined,
    data: CheckoutData,
  ): { id: number | null; emails: string[] } {
    const emails = [customer?.email, data.billing.email]
      .filter((e): e is string => Boolean(e))
      .map((e) => e.toLowerCase());
    return { id: customer?.id ?? null, emails: [...new Set(emails)] };
  }

  private toAddress(partial: Partial<Address> | undefined): Address {
    return {
      firstName: partial?.firstName ?? '',
      lastName: partial?.lastName ?? '',
      company: partial?.company ?? '',
      address1: partial?.address1 ?? '',
      address2: partial?.address2 ?? '',
      city: partial?.city ?? '',
      state: partial?.state ?? '',
      postcode: partial?.postcode ?? '',
      country: partial?.country ?? '',
      email: partial?.email ?? '',
      phone: partial?.phone ?? '',
    };
  }
}

function preliminaryNeedsShipping(calculated: CalculatedCart): boolean {
  return calculated.needsShipping;
}

export function isEmail(value: string): boolean {
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value.trim());
}

/** WC_Validation::is_phone — digits, spaces, dashes, parens, leading +. */
function isPhone(value: string): boolean {
  return !/[^\s\d\-+().]/.test(value.trim()) && value.replace(/\D/g, '').length >= 3;
}

const ADDRESS_FIELD_KEYS: Record<AddressField, keyof Address> = {
  first_name: 'firstName',
  last_name: 'lastName',
  company: 'company',
  country: 'country',
  address_1: 'address1',
  address_2: 'address2',
  city: 'city',
  state: 'state',
  postcode: 'postcode',
};
