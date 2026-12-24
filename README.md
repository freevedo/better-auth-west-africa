# better-auth-west-africa

Phone number sign-in for West Africa, built on [Better Auth](https://better-auth.com). Users type their number, receive a code by SMS and are signed in. No email or password needed.

> **Not ready for production.** The Orange provider has not been tested with real delivery yet, and the package is not on npm. Burkina Faso (+226) is the only supported country.

To try it without an SMS or an Orange account, run the [example app](example/README.md).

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

## Orange Burkina Faso

Create an app on [developer.orange.com](https://developer.orange.com) with the SMS API for Burkina Faso, buy a Bundle, and put the app's credentials in your environment (see [.env.example](.env.example)). Every real send is charged.

### With Better Auth

```ts
// auth.ts
import { betterAuth } from "better-auth";
import { westAfricaPhone } from "better-auth-west-africa";
import { createOrangeSmsProvider } from "better-auth-west-africa/orange";

export const auth = betterAuth({
  appName: "MonApp",
  plugins: [
    westAfricaPhone({
      sms: createOrangeSmsProvider({
        clientId: process.env.ORANGE_CLIENT_ID!,
        clientSecret: process.env.ORANGE_CLIENT_SECRET!,
        senderAddress: process.env.ORANGE_SENDER_ADDRESS, // optional
        senderName: process.env.ORANGE_SENDER_NAME, // optional
      }),
    }),
  ],
});
```

### Without Better Auth

`better-auth-west-africa/orange` does not need Better Auth installed. Use it for Codes or any other SMS.

```ts
import { createOrangeSmsProvider, SmsError } from "better-auth-west-africa/orange";

const sms = createOrangeSmsProvider({
  clientId: process.env.ORANGE_CLIENT_ID!,
  clientSecret: process.env.ORANGE_CLIENT_SECRET!,
});

try {
  const { reference } = await sms.send("+22670123456", "Votre commande est prête.");
  // Keep `reference` to match this SMS with its delivery receipt later. It can be missing.
} catch (error) {
  if (error instanceof SmsError) console.error(error.reason);
  else throw error;
}
```

The number must look like `+22670123456`: `send` does not check or reformat it. `parsePhoneNumber` does, but it comes from the main `better-auth-west-africa` import, which needs Better Auth.

### Sender Name

A Sender Name is what the recipient sees as the author: up to 11 letters, digits or spaces. To request one, open your app's **Configure** screen on developer.orange.com and choose **Request SN**. Approval takes up to 5 working days, and you must not use the name before then.

Without one, Orange's default is used. Orange says some countries no longer accept the default, without saying which.

### Balance

`checkBalance()` tells you the SMS left in your Bundles for Burkina Faso and when they expire, so you can buy more before sign-in stops working. It sends no SMS and, unlike a send, is safe to run again.

```js
// check-balance.mjs
import { createOrangeSmsProvider } from "better-auth-west-africa/orange";
import { alertSomeone } from "./alert.mjs"; // your own function

const sms = createOrangeSmsProvider({
  clientId: process.env.ORANGE_CLIENT_ID,
  clientSecret: process.env.ORANGE_CLIENT_SECRET,
});

let balance;
try {
  balance = await sms.checkBalance();
} catch (error) {
  // A failed check is not a healthy Bundle.
  await alertSomeone(`SMS Balance check failed: ${error.message}`);
  process.exit(1);
}

const { smsLeft, expiresAt, warnings } = balance;
if (warnings.length) {
  const date = expiresAt?.toISOString() ?? "none";
  await alertSomeone(`SMS Bundle: ${warnings.join(", ")}. ${smsLeft} SMS left, expiry: ${date}`);
}
```

Run it once a day, for example with cron. Use full paths, because cron has a minimal `PATH`:

```cron
0 8 * * * cd /path/to/app && /path/to/node --env-file=.env check-balance.mjs
```

| Warning | Meaning |
| --- | --- |
| `LOW` | Fewer than 100 SMS left |
| `EXPIRES_SOON` | The expiry date is 3 days away or less |
| `EXPIRED` | Every Bundle has expired |
| `NO_BUNDLE` | Orange lists no Bundle for Burkina Faso |

A healthy Balance has no warnings. `smsLeft` adds up the Bundles that have not expired, and `expiresAt` is the earliest date among those with SMS left, or among all of them when none has any. It is the latest date when all have expired, and `null` when there is no Bundle.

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

The Orange provider rejects with an `SmsError`, from `checkBalance()` as from `send`. It has a `reason`, and the HTTP `status` when Orange answered:

| Reason | Meaning |
| --- | --- |
| `CREDENTIALS_REFUSED` | Orange refused your client ID, secret or token |
| `RATE_LIMITED` | Too many requests (Orange allows 5 SMS per second) |
| `SENDER_NAME_REFUSED` | Usually a Sender Name that Orange has not approved |
| `REFUSED` | Orange refused for another reason. An empty or expired Bundle most likely shows as this, not confirmed yet: check with `checkBalance()` |
| `TIMEOUT` | No answer within 10 seconds, token included |
| `NETWORK_ERROR` | The connection to Orange failed |
| `PROVIDER_ERROR` | Orange had a server error or gave an unusable answer |

Don't resend automatically after `TIMEOUT`, `NETWORK_ERROR` or `PROVIDER_ERROR`: the SMS may already be sent and charged.

With Better Auth, the user gets `SMS_NOT_SENT`, and the plugin logs only the reason: never the number, the Code or Orange's answer.

If you set Better Auth's `advanced.backgroundTasks`, it answers "code sent" before the SMS leaves, so users won't see a failed send. The reason is still logged.

## Development

```bash
pnpm install
pnpm test
pnpm typecheck
pnpm build
```

Project vocabulary is in [GLOSSARY.md](GLOSSARY.md), decisions are in [docs/adr](docs/adr).

## Releases

Every merge to `main` runs CI. If it passes, a release is made when the commits since the last tag call for one: the version in `package.json` and `CHANGELOG.md` are updated, then the tag `vX.Y.Z` and a GitHub release are created. Releases are on GitHub only for now, not on npm.

| Commit type | Version |
| --- | --- |
| `fix`, `perf` | patch (0.1.0 → 0.1.1) |
| `feat` | minor (0.1.0 → 0.2.0) |
| breaking change | minor while below 1.0, major afterwards |
| `docs`, `chore`, `ci`, `build`, `test`, `style`, `refactor` | no release |

- PRs are squash-merged, so the **PR title** decides the version. Mark a breaking change with `!` in the title (`feat!: …`). A `BREAKING CHANGE:` footer in the PR description also counts.
- `revert` releases nothing, so title a revert that must ship as `fix:`.
- Never set tags or versions by hand, and don't edit `CHANGELOG.md`.
- Don't write `[skip ci]` in a PR title or description: the release would be skipped.
- The workflow pushes the release commit with GitHub's built-in token. If `main` gets protected later, that token can no longer push it: you will need a separate token that is allowed to push to `main`.

## License

MIT
