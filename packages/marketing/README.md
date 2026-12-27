# @spacendigital/marketing

An email list that people join and leave by themselves, with a record of what each of them agreed to,
a bar across the page for what everyone should know, a pop-up that knows its place, and a reminder for
subscribers who left something in their cart.
A shop without this package does exactly what it did before.

```ts
import { MarketingPlugin } from '@spacendigital/marketing';
import { ResendTransport, createSpcndApp, sqlite } from 'spcnd-ecom';

const app = await createSpcndApp({
  db: sqlite('./spcnd.db'),
  marketingEmail: new ResendTransport(process.env.RESEND_KEY),
  plugins: [MarketingPlugin],
});
```

The shop's address in the settings (`store_url`) has to be the one where people reach `/api`, because
the links in the emails start with it.

## How someone gets on the list

1. A form in the shop sends their address. The answer is the same for every address, so nobody can
   find out who is on the list.
2. They get one email with a link. It has no advertising in it.
3. The link opens a page with one button, and pressing that is the yes. Opening the link isn't,
   because mail programs open links by themselves.

The shop owner can switch 2 and 3 off, for example for a shop that sells only in the US. An address
that nobody confirms is deleted after 30 days. One address gets at most three of these emails a day.

## The form in the shop's pages

A display is something that the shop shows. The owner makes one, says what it says and from when to
when, and switches it on. The newest form that is on at a place is the one that shows.

```http
POST /api/v1/marketing/displays
{ "name": "Footer", "place": "footer", "live": true, "words": { "title": "10% off your first order" } }
```

The shop's theme only says where forms can stand:

```astro
---
import SignUpForm from '@spacendigital/marketing/astro/SignUpForm.astro';
---
<SignUpForm core={app.core} place="footer" />
```

```tsx
import { SignUpForm } from '@spacendigital/marketing/react';

<SignUpForm place="footer" />
```

```html
<div data-spcnd-form="footer"></div>
<script src="/api/store/marketing/script.js" async></script>
```

All three show the same form. In Astro it's in the page from the start and works without JavaScript. In
the other two it comes a moment later, so give its place a `min-height` if things below it may not move.
It takes the font, size and colour of the page around it, and its button the shop's own colour
(`email_base_color`). The script is less than 2 KB. A second one of 2 KB comes only in a shop that has a
bar or a pop-up. Nothing comes from another company's server.

After a sign-up that puts a code in the cart, the page gets the event `spcnd:cart-updated`.

| In a display | |
| --- | --- |
| `name` | For the owner |
| `kind` | `form` unless given, or `bar`, or `popup` |
| `place` | Where in the pages a form stands: `footer` unless given |
| `live`, `startsAt`, `endsAt` | Whether it's on, and from when to when |
| `words` | `title`, `text`, `button`, `promise`. What isn't there comes from the settings |
| `color` | Like `#720eec`. The shop's own unless given. The letters on it turn black or white, whichever is easier to read |
| `offer` | What a new subscriber gets |

## The bar across the page

One line for free shipping, holiday hours or a sale, with a link if you like:

```http
POST /api/v1/marketing/displays
{ "name": "Shipping", "kind": "bar", "live": true, "words": { "text": "Free shipping from $50.", "button": "See what's new" },
  "link": "/new", "rules": { "never": ["/checkout", "/cart"] } }
```

```astro
---
import Marketing from '@spacendigital/marketing/astro/Marketing.astro';
---
<body>
  <Marketing core={app.core} />
```

```tsx
import { Marketing } from '@spacendigital/marketing/react';

<Marketing path={pathname} />
```

In Astro the bar is at the top and comes with the page, so nothing moves. With React or the script
above, it lies over the bottom edge instead of pushing the page down, and the page gets that much room
at its end. Anyone can close it. It then stays away for 30 days, or for the `rememberDays` in the
settings. The browser keeps the number of the bar and that date for it, and nothing about the person.

| In a bar | |
| --- | --- |
| `words` | `text`, and `button` for the words of the link. Without `button`, the whole line is the link |
| `link` | An address in the shop like `/sale`, or a whole one |
| `rules` | `only` and `never` are lists of pages. `/blog/*` is every page below `/blog/`. `device` is `phone` or `computer` |

The newest bar that fits the page and the screen shows, never two. Closing it doesn't bring up another.

## The pop-up

A box in the corner of a computer's screen, or along the bottom of a phone's, with the sign-up form:

```http
POST /api/v1/marketing/displays
{ "name": "Welcome", "kind": "popup", "live": true, "words": { "title": "10% off your first order" },
  "offer": { "type": "percent", "amount": "10" } }
```

It comes with the same component or script as the bar. Unless the owner changes something:

- It waits for the second page of a visit, and three seconds then. On the first page it comes only to
  someone who read half of a long one.
- It comes once a visit, never over an open dialog, and stays away for 30 days after closing. After a
  sign-up it doesn't come back to that browser.
- It never comes to the cart, the checkout, the login or someone's account. These are the `quietPages`
  in the settings, for a shop whose pages have other names.
- It doesn't take the focus. The page can still be read, and on a phone two thirds of it stay free.
- A browser that keeps nothing gets none, because it would come back on every page.

| In a pop-up | |
| --- | --- |
| `words` | Like in a form. The title is also its name for screen readers |
| `link` | A link instead of the form, with `button` for its words |
| `rules` | `only`, `never` and `device` like for a bar. `page`: 1, 2 or 3. `wait`: seconds. `leaving`: on a computer, wait until someone is about to leave |

A link to `#popup-3`, in a bar or anywhere in the shop's pages, opens pop-up 3 as a dialog, also for
someone who closed it before.

## A code for joining

A display can give each new subscriber a discount code of their own:

```http
PUT /api/v1/marketing/displays/1
{ "offer": { "type": "percent", "amount": "10", "prefix": "WELCOME", "daysValid": 30 } }
```

| In `offer` | |
| --- | --- |
| `type`, `amount` | `percent` or `fixed_cart`, and how much |
| `freeShipping`, `excludeSaleItems`, `combines` | `false` unless given. `combines` lets a code go together with others |
| `minimumAmount` | What the cart has to come to |
| `daysValid` | The code works until that day is over everywhere. Leave it out for ever |
| `prefix` | Codes start with it |

Send the `id` of the display as `display` when someone signs up. They get the code on the page after the
button, and it goes in their cart if that has no other code. Each code is a coupon that works once, so
checkout needs nothing new. It isn't tied to an address, because a guest types a code before their
address. One person gets one code, also when they leave and come back.

`GET /displays` says for each how many codes it gave out, how many orders used one, and what those came
to after refunds. It counts the same orders as the shop's reports, and can't count people who saw a
display and bought without a code. The codes don't show up in the shop's list of coupons, only when
someone searches for one.

## The welcome email

Whoever joins gets one email with their code, how long it works, and a way out. Nobody gets it twice, also
not after leaving and coming back. The owner can change its words, or switch it off (`welcome`).

**It needs the shop's postal address,** because American law wants one in every advertising email. Fill in
`store_address` and `store_city` in the shop's settings. Until then no advertising goes out, and
`postalAddress` in `GET /settings` is `null`.

When the mail service refuses an email, it's tried again. When nobody knows whether it went out, it isn't:
one email too few is better than the same one twice. Resend also gets a key that stops a repeat. A
transport of your own should throw `EmailRefusedError` when an email certainly didn't go out.

## The cart reminder

Someone on the list who leaves something in their cart gets one email about it, four hours after they
last touched the cart. It shows what's in there, at the prices of the moment, and a button that puts it
in the cart of whatever device they open it on. That button works for 30 days.

It goes only to people on the list. Typing an address at checkout isn't agreeing. The sentence beside
the address says that there are reminders (`promiseCart`), and is kept with what they agreed to.

**Whose cart is it?** The one in the browser where they signed up, for the two days that a cart lives,
and the one in their account when they're signed in with that address. A sign-up therefore gives the
browser the shop's own cart cookie, if it has none. What's in other people's carts is never kept. When a
subscriber passes the link on, a friend gets the products, but whose cart that is doesn't change.

There is no email when

- they ordered since, on any device, or emptied the cart. An order that still waits for its payment
  doesn't count,
- everything in it is sold out or no longer for sale,
- they had one in the last 24 hours, or left the list,
- the shop has no postal address, like for the welcome email.

| In `PUT /settings` | |
| --- | --- |
| `cartReminders` | `1` unless changed. `2` sends another one a day after the first, if the cart is still as it was. `0` is none |
| `cartHours` | How long to wait, from 1 to 20 hours. `4` unless changed |

A cart lives for two days, unless the shop's `session_expiration_seconds` says otherwise. A reminder
needs it to be there still.

## At checkout

A box to tick, never ticked beforehand. Put it in the form for ordering:

```astro
---
import CheckoutTick from '@spacendigital/marketing/astro/CheckoutTick.astro';
---
<CheckoutTick core={app.core} />
```

```tsx
import { CheckoutTick } from '@spacendigital/marketing/react';

<CheckoutTick />
```

```html
<div data-spcnd-tick></div>
```

The form then has a field `marketing`. Send it along to `POST /api/store/checkout`, as `"yes"` or `true`.
They get the same email to confirm as from a form, and nobody who is on the list already gets one.

## How someone gets off it

Every email has the two headers that give Gmail and Yahoo a button of their own. That button, and the
link, work without a login or a cookie. Whoever left stays off until they sign up again.

## Addresses

| For the shop's pages | |
| --- | --- |
| `GET /api/store/marketing/displays` | What's on now, as HTML. The same for everyone, so it may be kept for five minutes |
| `GET /api/store/marketing/script.js`, `over.js` | The script for shops without a framework, and what it loads for a bar or a pop-up |
| `POST /api/store/marketing/signups` | `email`, and `display` or `form` to say where it happened. As JSON it answers `{ message, code }`. A plain form without JavaScript gets a page. Hide a field called `website`: who fills it in is a machine |
| `GET`, `POST /api/store/marketing/confirm?t=…` | The page with the button, and the button |
| `GET /api/store/marketing/cart?t=…` | The button in a cart reminder: fills the visitor's cart and goes on to `/cart` |
| `GET`, `POST /api/store/marketing/leave?t=…` | The page and the button for leaving |

| For staff, under `/api/v1/marketing` | |
| --- | --- |
| `GET /people` | The list, newest first: `status`, `search`, `page`, `per_page` |
| `GET /people/{id}` | One person, with everything they agreed to, their codes, the emails they got and the carts they left |
| `POST /people/{id}/leave` | Take someone off |
| `GET`, `POST /displays`, and `GET`, `PUT`, `DELETE /displays/{id}` | What the shop shows, with what its codes sold |
| `GET`, `PUT /settings` | `confirm`, `welcome`, `cartReminders`, `cartHours`, `rememberDays`, `quietPages`, and `words`: every text that a shopper reads |

A visitor can send ten sign-ups in ten minutes. That needs `x-forwarded-for`, which the server in front
of the shop sets. Without it there is no such limit, only the three emails a day for each address.

Part of [spcnd-ecom](../../README.md).
