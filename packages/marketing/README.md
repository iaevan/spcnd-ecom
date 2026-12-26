# @spacendigital/marketing

An email list that people join and leave by themselves, with a record of what each of them agreed to.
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

A display is what the shop shows to get people on the list. The owner makes one, says what it says and
from when to when, and switches it on. The newest one that is on at a place is the one that shows.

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
(`email_base_color`). The script is less than 2 KB, and nothing comes from another company's server.

After a sign-up that puts a code in the cart, the page gets the event `spcnd:cart-updated`.

| In a display | |
| --- | --- |
| `name` | For the owner |
| `place` | Where in the pages: `footer` unless given |
| `live`, `startsAt`, `endsAt` | Whether it's on, and from when to when |
| `words` | `title`, `text`, `button`, `promise`. What isn't there comes from the settings |
| `offer` | What a new subscriber gets |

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

## How someone gets off it

Every email has the two headers that give Gmail and Yahoo a button of their own. That button, and the
link, work without a login or a cookie. Whoever left stays off until they sign up again.

## Addresses

| For the shop's pages | |
| --- | --- |
| `GET /api/store/marketing/displays` | What's on now, as HTML. The same for everyone, so it may be kept for five minutes |
| `GET /api/store/marketing/script.js` | The script for shops without a framework |
| `POST /api/store/marketing/signups` | `email`, and `display` or `form` to say where it happened. As JSON it answers `{ message, code }`. A plain form without JavaScript gets a page. Hide a field called `website`: who fills it in is a machine |
| `GET`, `POST /api/store/marketing/confirm?t=…` | The page with the button, and the button |
| `GET`, `POST /api/store/marketing/leave?t=…` | The same for leaving |

| For staff, under `/api/v1/marketing` | |
| --- | --- |
| `GET /people` | The list, newest first: `status`, `search`, `page`, `per_page` |
| `GET /people/{id}` | One person, with everything they agreed to and their codes |
| `POST /people/{id}/leave` | Take someone off |
| `GET`, `POST /displays`, and `GET`, `PUT`, `DELETE /displays/{id}` | What gives out codes, with what they sold |
| `GET`, `PUT /settings` | `confirm`, and `words`: every text that a shopper reads |

A visitor can send ten sign-ups in ten minutes. That needs `x-forwarded-for`, which the server in front
of the shop sets. Without it there is no such limit, only the three emails a day for each address.

Part of [spcnd-ecom](../../README.md).
