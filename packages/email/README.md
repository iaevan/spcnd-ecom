# @spacendigital/email

Transactional email: WooCommerce's 22 templates as React components, sent from
order and account events through the job queue.

Transports: console (default), SMTP, Resend and SendGrid. Pick one with
`provideTransport(transport)` or `createSpcndApp({ email })`. Advertising can go another way:
`createSpcndApp({ email, marketingEmail })`.

Part of [spcnd-ecom](../../README.md).
