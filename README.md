# better-auth-west-africa

Phone number sign-in for West Africa, built on [Better Auth](https://better-auth.com). Users type their number, receive a code by SMS and are signed in. No email or password needed.

> **Not ready for production.** There is no real SMS provider yet, and the package is not on npm. Burkina Faso (+226) is the only supported country.

## Usage

```ts
// auth.ts
import { betterAuth } from "better-auth";
import { createFakeSmsProvider, westAfricaPhone } from "better-auth-west-africa";

export const auth = betterAuth({
  appName: "MonApp", // starts the SMS: "MonApp : votre code est 123456. …"
  plugins: [
    westAfricaPhone({
      // Prints codes in the terminal. Refuses to work in production.
      sms: createFakeSmsProvider({ log: console.info }),
    }),
  ],
});
```

```ts
// auth-client.ts
import { createAuthClient } from "better-auth/client";
import { westAfricaPhoneClient } from "better-auth-west-africa/client";

export const authClient = createAuthClient({ plugins: [westAfricaPhoneClient()] });

await authClient.phoneNumber.sendOtp({ phoneNumber: "70 12 34 56" });
await authClient.phoneNumber.verify({ phoneNumber: "70 12 34 56", code: "123456" });
```

`70123456`, `+226 70 12 34 56` and `0022670123456` are the same person. The number is stored as `+22670123456`.

A new user gets an empty name and a placeholder email ending in `@phone.invalid`, because Better Auth requires an email. Don't send mail to it.

## Send limits

Every SMS costs money, so limits are always on. These are the defaults:

```ts
westAfricaPhone({
  sms,
  limits: {
    cooldownSeconds: 30, // between two codes to one number
    perNumberPerHour: 5,
    perIpPerHour: 20, // mobile users often share an IP address
    dailyCap: 200, // SMS for the whole app, resets at midnight UTC
  },
  onDailyCapReached: () => alertSomeone(),
});
```

A refused request sends nothing and keeps the previous code valid. The error has a `code` and `retryAfterSeconds`:

| Code | Status | Meaning |
| --- | --- | --- |
| `SEND_LIMIT_REACHED` | 429 | This number or IP address must wait |
| `DAILY_CAP_REACHED` | 503 | **Nobody** can get a code until midnight UTC |

Set `dailyCap` above your busiest day: an attacker who reaches it blocks new sign-ins for everyone, but cannot empty your bundle.

Counts are kept in an `smsCounter` table in your database, with phone numbers and IP addresses hashed. Create it with `npx auth migrate`, or `npx auth generate` for Prisma and Drizzle.

Behind a proxy, set Better Auth's `advanced.ipAddress` so it can find the client's IP address. Without it, all callers it cannot identify share one limit of `perIpPerHour`, which can block real users. Your proxy must also set or append to `x-forwarded-for` itself: if it passes the caller's own header through, the IP limit can be avoided with a fake address. When calling `auth.api.sendPhoneNumberOTP` from your server for a user, pass their `headers`, or the IP limit is skipped.

## Failed sends

If you set Better Auth's `advanced.backgroundTasks`, it answers "code sent" before the SMS leaves, so users won't see a failed send.

## Development

```bash
pnpm install
pnpm test
pnpm typecheck
pnpm build
```

Project vocabulary is in [GLOSSARY.md](GLOSSARY.md), decisions are in [docs/adr](docs/adr).

## License

MIT
