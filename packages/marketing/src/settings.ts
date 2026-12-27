import { type SettingsService, SpcndError } from '@spacendigital/core';

/**
 * Everything a shopper or a reader of the emails gets to see. The owner can change each
 * one, or put it in another language. `{shop}` becomes the name of the shop.
 */
export const DEFAULT_WORDS = {
  /** For screen readers and hyphens: `en`, `de`, `ar`. */
  language: 'en',
  /** Stands beside the address in the form, and is kept as what they agreed to. */
  promise: 'Offers and news from {shop}, about twice a month. You can leave at any time.',
  /** Comes after that, and after `checkoutTick`, for as long as there are reminders. */
  promiseCart: 'This includes a reminder when something is left in the cart.',
  formTitle: 'Get our news first',
  formText: '',
  emailLabel: 'Email address',
  formButton: 'Sign me up',
  noConnection: "That didn't work. Check your connection and try again.",
  /** For screen readers: what the bar at the top is. */
  barLabel: 'Announcement',
  close: 'Close',
  almostDone: "Almost done. Press the button in the email we've just sent you.",
  onTheList: "You're on the list.",
  wrongAddress: "That doesn't look like an email address.",
  tooOften: 'That was a bit much at once. Please try again in ten minutes.',
  backToShop: 'Back to {shop}',

  confirmSubject: 'Do you want emails from {shop}?',
  confirmText: 'Someone, hopefully you, signed up for emails from {shop} with this address.',
  confirmButton: 'Yes, sign me up',
  confirmIgnore: "Wasn't it you? Then do nothing, and you won't get any.",
  confirmed: "You're on the list. Thank you!",
  linkTooOld: "This link doesn't work any more. Sign up again to get a new one.",

  yourCode: 'Your discount code:',
  codeOnce: 'It works once.',
  /** `{date}` is written the way the language does. */
  codeUntil: 'It works once, until {date}.',
  codeMinimum: 'Your order has to be at least {amount}.',
  codeInCart: "It's in your cart already.",
  codeEnter: 'Enter it at checkout.',

  welcomeSubject: 'Welcome to {shop}',
  welcomeText: "Thank you for signing up. You'll hear from us when there's something new.",
  welcomeButton: 'Go to the shop',
  /** Under every email that goes to the list. */
  why: 'You get this because you signed up for emails from {shop}.',
  leaveLink: 'Stop getting these emails',

  cartSubject: 'You left something in your cart',
  cartText: 'The button below puts it back, on any device.',
  cartButton: 'Back to my cart',
  cartGone: "We couldn't bring this cart back. What was in it may be sold out.",

  /** Beside the box to tick at checkout, and kept as what they agreed to. */
  checkoutTick:
    'Email me offers and news from {shop}, about twice a month. I can leave at any time.',

  leaveQuestion: 'Do you want to stop getting offers and news from {shop}?',
  leaveButton: 'Yes, take me off the list',
  left: "You're off the list, and won't get any more offers or news.",
  linkUnknown:
    "This link doesn't work. Try the one in the newest email, or answer that email and ask us to take you off.",
};

export type Words = typeof DEFAULT_WORDS;

export interface MarketingSettings {
  /** Whether people have to press a button in an email before they are on the list. */
  confirm: boolean;
  /** Whether new subscribers get an email with their code. */
  welcome: boolean;
  /** How many emails someone on the list gets about a cart they left: 0, 1 or 2, a day apart. */
  cartReminders: number;
  /** After how many hours the first one goes out. */
  cartHours: number;
  /** For how long something stays away that a visitor closed. 0 is until they close the tab. */
  rememberDays: number;
  /** Pages that never get a pop-up. */
  quietPages: string[];
  words: Words;
}

const QUIET = ['/cart', '/checkout', '/account', '/my-account', '/login', '/register'].flatMap(
  (page) => [page, `${page}/*`],
);

/** What stands beside an address or a box to tick, and is kept as what they agreed to. */
export const agreement = (promise: string, { promiseCart }: Words) =>
  [promise, promiseCart].filter(Boolean).join(' ');

const KEY = 'marketing';
const MAX_LENGTH = 1000;
/** A cart lives for two days, and the second reminder has to fit in. */
const MAX_CART_HOURS = 20;

const wrong = (message: string) => new SpcndError(message, 'invalid_marketing_settings', 400);

const isWhole = (value: unknown, least: number, most: number): value is number =>
  Number.isInteger(value) && Number(value) >= least && Number(value) <= most;

/** Whether it's a list of addresses in the shop. */
export function isPages(value: unknown): value is string[] {
  const isPage = (page: unknown) =>
    typeof page === 'string' && page.startsWith('/') && page.length <= 200;
  return Array.isArray(value) && value.length <= 50 && value.every(isPage);
}

function isLanguage(text: string): boolean {
  try {
    return Intl.getCanonicalLocales(text).length > 0;
  } catch {
    return false;
  }
}

/** What the owner set, on top of what comes with the package. */
export class MarketingSettingsStore {
  constructor(private readonly settings: SettingsService) {}

  async get(): Promise<MarketingSettings> {
    const {
      confirm = true,
      welcome = true,
      cartReminders = 1,
      cartHours = 4,
      rememberDays = 30,
      quietPages = QUIET,
      words,
    } = await this.changes();
    return {
      confirm,
      welcome,
      cartReminders,
      cartHours,
      rememberDays,
      quietPages,
      words: { ...DEFAULT_WORDS, ...words },
    };
  }

  /** The words as they are shown, with the name of the shop in them. */
  async words(): Promise<Words> {
    const { words, cartReminders } = await this.get();
    if (!cartReminders) words.promiseCart = '';
    const shop = await this.settings.getString('store_name');
    return Object.fromEntries(
      Object.entries(words).map(([key, text]) => [key, text.replaceAll('{shop}', () => shop)]),
    ) as Words;
  }

  /** Changes only what is given. An empty text brings back the one that came with the package. */
  async save(input: {
    confirm?: unknown;
    welcome?: unknown;
    cartReminders?: unknown;
    cartHours?: unknown;
    rememberDays?: unknown;
    quietPages?: unknown;
    words?: unknown;
  }): Promise<MarketingSettings> {
    const { confirm, welcome, cartReminders, cartHours } = input;
    const { rememberDays, quietPages, words = {} } = input;
    if (confirm !== undefined && typeof confirm !== 'boolean') {
      throw wrong('confirm is true or false.');
    }
    if (welcome !== undefined && typeof welcome !== 'boolean') {
      throw wrong('welcome is true or false.');
    }
    if (cartReminders !== undefined && !isWhole(cartReminders, 0, 2)) {
      throw wrong('cartReminders is 0, 1 or 2.');
    }
    if (cartHours !== undefined && !isWhole(cartHours, 1, MAX_CART_HOURS)) {
      throw wrong(`cartHours is a whole number from 1 to ${MAX_CART_HOURS}.`);
    }
    if (rememberDays !== undefined && !isWhole(rememberDays, 0, 365)) {
      throw wrong('rememberDays is a whole number from 0 to 365.');
    }
    if (quietPages !== undefined && !isPages(quietPages)) {
      throw wrong('quietPages is a list of at most 50 pages like "/cart" or "/account/*".');
    }
    if (typeof words !== 'object' || words === null) {
      throw wrong('words is an object with a text for each name.');
    }
    const saved = await this.changes();
    const all: Partial<Words> = { ...saved.words };
    for (const [key, text] of Object.entries(words)) {
      if (!Object.hasOwn(DEFAULT_WORDS, key)) {
        throw wrong(`There is no text called "${key}".`);
      }
      if (typeof text !== 'string' || text.length > MAX_LENGTH) {
        throw wrong(`"${key}" is a text of at most ${MAX_LENGTH} letters.`);
      }
      if (key === 'language' && text.trim() && !isLanguage(text.trim())) {
        throw wrong('A language looks like "en", "pt-BR" or "ar".');
      }
      if (text.trim()) all[key as keyof Words] = text.trim();
      else delete all[key as keyof Words];
    }
    await this.settings.set(KEY, {
      confirm: confirm ?? saved.confirm,
      welcome: welcome ?? saved.welcome,
      cartReminders: cartReminders ?? saved.cartReminders,
      cartHours: cartHours ?? saved.cartHours,
      rememberDays: rememberDays ?? saved.rememberDays,
      quietPages: quietPages ?? saved.quietPages,
      words: all,
    });
    return this.get();
  }

  private async changes(): Promise<
    Partial<Omit<MarketingSettings, 'words'>> & { words?: Partial<Words> }
  > {
    return JSON.parse((await this.settings.getString(KEY)) || '{}');
  }
}
