# better-auth-west-africa

[Français](README.fr.md)

Phone number sign-in for West Africa, built on [Better Auth](https://better-auth.com). Users type their number, receive a code by SMS and are signed in. No email or password needed.

> **Early version.** Codes have been delivered on Orange, Moov and Telecel, but with only a few messages: arrival rate and delay are not measured. Burkina Faso (+226) is the only supported country.

To try it without an SMS or an Orange account, run the [example app](example/README.md).

## Quick start

From nothing to a working sign-in on your machine, with a fake provider that prints the Code instead of sending an SMS. You need Node 24 and curl.

### Create the app

Create an empty app:

```bash
mkdir my-app
cd my-app
npm init -y
npm pkg set type=module
npm install "better-auth@~1.7.32" better-auth-west-africa
```

Create these two files in `my-app`:

```ts
// auth.ts
import { DatabaseSync } from "node:sqlite";
import { betterAuth } from "better-auth";
import { createFakeSmsProvider, westAfricaPhone } from "better-auth-west-africa";

export const auth = betterAuth({
  appName: "MonApp", // starts the SMS: "MonApp : votre code est 123456. …"
  baseURL: "http://localhost:3000",
  database: new DatabaseSync("auth.sqlite"),
  session: { expiresIn: 90 * 24 * 60 * 60 }, // 90 days
  plugins: [
    westAfricaPhone({
      // Prints codes in the terminal. Refuses to work in production.
      sms: createFakeSmsProvider({ log: console.info }),
    }),
  ],
});
```

```ts
// server.ts
import { createServer } from "node:http";
import { toNodeHandler } from "better-auth/node";
import { auth } from "./auth.ts";

createServer(toNodeHandler(auth)).listen(3000, "localhost");
```

Create the database tables. Answer yes when asked, to install the `auth` command and then to apply the migration:

```bash
npx auth@1.7.32 migrate
```

Start the server. It keeps running and prints nothing yet:

```bash
node server.ts
```

### Sign in

Open a **second terminal** in `my-app` and ask for a Code:

```bash
curl -X POST http://localhost:3000/api/auth/phone-number/send-otp \
  -H "content-type: application/json" \
  -d '{"phoneNumber":"70 12 34 56"}'
```

The first terminal shows a line starting with `[fake SMS]`. Replace `123456` below with the Code from that line:

```bash
curl -X POST http://localhost:3000/api/auth/phone-number/verify \
  -H "content-type: application/json" \
  -c cookies.txt \
  -d '{"phoneNumber":"70 12 34 56","code":"123456"}'
```

The session cookie is now in `cookies.txt`. Use it to see the signed-in user:

```bash
curl -b cookies.txt http://localhost:3000/api/auth/get-session
```

The server also warns `No trusted client IP`. That is normal here; see [Client IP address](#client-ip-address) before launch. A second Code for the same number within 30 seconds is refused, see [Send limits](#send-limits).

### In the browser

In your front-end code, use Better Auth's client instead of curl:

```ts
// auth-client.ts
import { createAuthClient } from "better-auth/client";
import { westAfricaPhoneClient } from "better-auth-west-africa/client";

export const authClient = createAuthClient({ plugins: [westAfricaPhoneClient()] });

await authClient.phoneNumber.sendOtp({ phoneNumber: "70 12 34 56" });
await authClient.phoneNumber.verify({ phoneNumber: "70 12 34 56", code: "123456" });
```

This sample assumes your page and Better Auth are on the same address. If they are not, pass the server's address as `baseURL` to `createAuthClient`, and follow Better Auth's documentation on trusted origins, CORS and cookies.

For a complete sign-in page, see the [example app](example/README.md).

`70123456`, `+226 70 12 34 56` and `0022670123456` are the same person. The number is stored as `+22670123456`.

A new user gets an empty name and a placeholder email ending in `@phone.invalid`, because Better Auth requires an email. Don't send mail to it.

## Orange Burkina Faso

Create an app on [developer.orange.com](https://developer.orange.com) with the SMS API for Burkina Faso, buy a Bundle, and put the app's credentials in your environment (see [.env.example](.env.example)). Every real send is charged.

### With Better Auth

In the [quick start](#quick-start)'s `auth.ts`, replace the `better-auth-west-africa` import line and `plugins`, and keep everything else:

```ts
// auth.ts: what changes
import { westAfricaPhone } from "better-auth-west-africa";
import { createOrangeSmsProvider } from "better-auth-west-africa/orange";

// In betterAuth({ … }):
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
```

Node does not read a `.env` file by itself. If yours is in one, start the server with `node --env-file=.env server.ts`, and keep the file out of git.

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

The `senderName` option exists but has not been tested with Orange.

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

Counts are kept in an `smsCounter` table in your database, with phone numbers and IP addresses hashed. Create it with `npx auth@1.7.32 migrate`, or `npx auth@1.7.32 generate` for Prisma and Drizzle.

### Your own rules

All these settings are optional:

```ts
westAfricaPhone({
  sms,
  allowedAttempts: 5,
  limits: {
    perNumber: [
      { codes: 3, seconds: 600 },
      { codes: 6, seconds: 86_400 },
    ],
    refundFailedSends: true,
  },
});
```

- `allowedAttempts`: how many wrong guesses one code allows, 3 by default. After the last one, even the right code is refused (403 `TOO_MANY_ATTEMPTS`) and the user must ask for a new one.
- `limits.perNumber`: how many codes one number may request over periods you choose, all enforced together. Each period starts with its first code. The list **replaces** the default of 5 per hour; if you also set `perNumberPerHour`, both are enforced.
- `limits.refundFailedSends`: gives a failed send back to the number, IP address and cooldown limits, so users are not locked out when Orange is down. Off by default.

A bad value stops the app at start-up.

Before you turn on `refundFailedSends`, know what it risks. A failed send is not always free: after a timeout or a network error the SMS may still arrive and be charged. Users, and attackers, can also retry at once. The daily cap still counts every attempt, so your bundle is protected, but retries during an outage use the cap up sooner, and then **nobody** gets a code until midnight UTC.

### Client IP address

Callers whose IP address Better Auth cannot read share one limit of `perIpPerHour`, which can block real users. It reads the address from headers, so without a proxy, anyone can also avoid the limit by forging one: put the app behind a proxy that sets it.

After deploying, `No trusted client IP` in the log means the address is not found. Its absence does not prove that the header cannot be forged: also send a request with a made-up `x-forwarded-for` from outside, and check that the session's stored IP address is your real one.

It reads `x-forwarded-for` by default. If you have a single proxy that overwrites this header with the client's address, you need no setting. If the header holds several addresses, because your proxy appends to it or you have several proxies, list your proxies in `trustedProxies`, otherwise the header is ignored:

```ts
// auth.ts: inside betterAuth({ … })
advanced: {
  ipAddress: {
    ipAddressHeaders: ["x-forwarded-for"], // only headers your proxy sets
    trustedProxies: ["10.0.0.0/24"], // example: use your own proxies' addresses
  },
},
```

- `ipAddressHeaders`: list only headers your proxy sets, replacing any client value (or appending to it, with `trustedProxies`).
- `trustedProxies`: IP addresses or CIDR ranges of your own proxies, never of your clients.

Your app must be reachable only through the proxy. If a caller's own header gets through unchanged, the IP limit can be avoided with a fake address.

When calling `auth.api.sendPhoneNumberOTP` from your server for a user, pass their `headers`, or the IP limit is skipped.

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

## Before you launch

- [ ] Set `NODE_ENV=production`. Only then are the fake provider and Better Auth's public default secret refused.
- [ ] Set a real `BETTER_AUTH_SECRET`, for example from `openssl rand -base64 32`, and keep it out of git.
- [ ] Set `baseURL` to your app's real `https` address.
- [ ] Switch to the [Orange provider](#orange-burkina-faso).
- [ ] Run the [migration](#send-limits) on the production database.
- [ ] Check that Better Auth finds the [client IP address](#client-ip-address).
- [ ] Choose your [Daily Cap](#send-limits).
- [ ] Check the [Balance](#balance) every day.
- [ ] Request your [Sender Name](#sender-name) if you want one. The option has not been tested with Orange.
- [ ] Read [who holds the number](#who-holds-the-number), [session length](#session-length) and [personal data](#personal-data).

## Who holds the number

A Code proves who holds the number **now**, not who created the account. Networks give abandoned numbers to new customers (recycled numbers), and a fraudster can get someone's number moved to their own SIM card (SIM swap). Either way, the new holder can sign in to the old account.

Add an extra check before payments, changes to account details and other sensitive actions. Another SMS Code is not an extra check, since it goes to the same number: use something the new holder would not have, such as a PIN chosen earlier.

## Session length

Every new sign-in costs an SMS. Better Auth's default session lasts 7 days, so users sign in more often. The [quick start](#quick-start) sets `expiresIn` to 90 days, which costs fewer SMS.

Better Auth extends the session when it is used, at most once a day. So it ends after 90 days without use, not 90 days after sign-in.

The risk is a shared phone: the next person stays signed in. Show a visible sign-out button, and choose a shorter length if your users often share phones.

## Personal data

The package and Better Auth store in your database:

- the phone number
- the IP address and browser of each session
- the Code, in clear, until it is used or Better Auth cleans it up (see [this decision](docs/adr/0001-extend-better-auth-phone-plugin.md))
- send counters, with hashed phone numbers and IP addresses

With the Orange provider, the number and the message go to Orange.

### Law in Burkina Faso

This is not legal advice. Read the text, and ask a lawyer if in doubt.

- Law n°037-2026/ALP of 3 August 2026 on the protection of persons regarding the processing of personal data was promulgated by decree n°2026-1034/PF of 22 September 2026. Source, a scanned PDF in French: [decree n°2026-1034/PF](https://cil.bf/wp-content/uploads/2026/10/DECRET-N%C2%B02026-1034-PF.pdf) ([all decrees](https://cil.bf/?page_id=1027)).
- Article 68 of the law repeals law n°001-2021/AN of 30 March 2021.
- Article 67 of the law gives data controllers six months from its entry into force to comply. We could not confirm the entry into force date: check it in the Journal officiel.

Check in the text:

- whether you must declare your processing, or ask for authorisation, first
- what to do after a data breach

In the sanctions, article 61 mentions declaration or authorisation, and article 63 mentions data breaches.

## Development

```bash
pnpm install
pnpm test
pnpm typecheck
pnpm build
```

Project vocabulary is in [GLOSSARY.md](GLOSSARY.md), decisions are in [docs/adr](docs/adr).

## Releases

Every merge to `main` runs CI. If it passes, a release is made when the commits since the last tag call for one: the version in `package.json` and `CHANGELOG.md` are updated, then the tag `vX.Y.Z` and a GitHub release are created. The version commit is pushed to `main` with the `RELEASE_TOKEN` secret, a fine-grained token (Contents: read and write) from a repository admin, who must be in the bypass list of the `main` ruleset; renew it before it expires. The version is then published to npm; setup and retries are in [docs/npm-publishing.md](docs/npm-publishing.md).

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
