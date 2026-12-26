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

## How someone gets off it

Every email has the two headers that give Gmail and Yahoo a button of their own. That button, and the
link, work without a login or a cookie. Whoever left stays off until they sign up again.

## Addresses

| For the shop's pages | |
| --- | --- |
| `POST /api/store/marketing/signups` | `email`, and `form` to say which form it was. As JSON it answers `{ message }`. A plain form without JavaScript gets a page. Hide a field called `website`: who fills it in is a machine |
| `GET`, `POST /api/store/marketing/confirm?t=…` | The page with the button, and the button |
| `GET`, `POST /api/store/marketing/leave?t=…` | The same for leaving |

| For staff, under `/api/v1/marketing` | |
| --- | --- |
| `GET /people` | The list, newest first: `status`, `search`, `page`, `per_page` |
| `GET /people/{id}` | One person, with everything they agreed to |
| `POST /people/{id}/leave` | Take someone off |
| `GET`, `PUT /settings` | `confirm`, and `words`: every text that a shopper reads |

A visitor can send ten sign-ups in ten minutes. That needs `x-forwarded-for`, which the server in front
of the shop sets. Without it there is no such limit, only the three emails a day for each address.

Part of [spcnd-ecom](../../README.md).
