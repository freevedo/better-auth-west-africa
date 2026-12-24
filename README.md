# better-auth-west-africa

Phone number sign-in for West Africa, built on [Better Auth](https://better-auth.com). Users type their number, receive a code by SMS and are signed in. No email or password needed.

> **Not ready for production.** There are no send limits and no real SMS provider yet, and the package is not on npm. Burkina Faso (+226) is the only supported country.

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
