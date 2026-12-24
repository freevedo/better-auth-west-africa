# Example: sign in with a phone number

A small Next.js app with SQLite and one page in French. It sends no SMS and needs no Orange account: the Code is printed in the terminal.

## Run it

You need Node 24 and pnpm. From the repository root:

```bash
pnpm install
pnpm build
cd example
pnpm install
pnpm dev
```

Open http://localhost:3000, type a number such as `70 12 34 56`, then copy the Code from the terminal. It is the line starting with `[fake SMS]`.

After changing the library, run `pnpm build` at the root, then `pnpm install` here, and restart `pnpm dev`.

## Files

| File | What it does |
| --- | --- |
| `auth.ts` | Better Auth on the server: database, 90 day sessions, fake provider |
| `auth-client.ts` | Better Auth in the browser |
| `instrumentation.ts` | Creates the database tables when the app starts |
| `app/api/auth/[...all]/route.ts` | Better Auth's endpoints |
| `app/page.tsx` | The sign-in page |
| `app/layout.tsx`, `app/style.css` | The HTML around the page, and its style |
| `sign-in.e2e.ts` | A test that signs in through the page |
| `playwright.config.ts` | Starts the app for the test |

The data is in `auth.sqlite`. Delete it to start again. Set `DATABASE_PATH` to put it elsewhere.

## Test

Stop `pnpm dev` first, because Next.js runs only one development server per folder. You need Google Chrome installed.

```bash
pnpm test
pnpm typecheck
```

The test uses port 3107. The app's output, with the Codes, goes to `.e2e/server.log`.

## Development only

There are no `build` or `start` scripts, on purpose. This app has no secret of its own and uses the fake provider, and both are refused in production.

To send real SMS, see [Orange Burkina Faso](../README.md#orange-burkina-faso).
