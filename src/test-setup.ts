import { DatabaseSync } from "node:sqlite";
import { betterAuth, type BetterAuthOptions } from "better-auth";
import { getMigrations } from "better-auth/db/migration";
import { createFakeSmsProvider } from "./fake-sms-provider.js";
import { westAfricaPhone, type WestAfricaPhoneOptions } from "./west-africa-phone.js";

export const BASE = "http://localhost:3000";

/** An app on a real in-memory SQLite database, created by Better Auth's own migration. */
export async function setup(
  options: Partial<WestAfricaPhoneOptions> = {},
  authOptions: Pick<BetterAuthOptions, "advanced"> = {},
) {
  const fake = createFakeSmsProvider();
  const db = new DatabaseSync(":memory:");
  const logs: unknown[] = [];
  const auth = betterAuth({
    ...authOptions,
    appName: "MonApp",
    baseURL: BASE,
    secret: "test-secret-that-is-long-enough-for-tests",
    database: db,
    logger: { log: (...args) => void logs.push(args) },
    plugins: [westAfricaPhone({ sms: fake, ...options })],
  });
  await (await getMigrations(auth.options)).runMigrations();

  const post = async (path: string, body: unknown, headers: Record<string, string> = {}) => {
    const response = await auth.handler(
      new Request(`${BASE}/api/auth${path}`, {
        method: "POST",
        headers: { "content-type": "application/json", origin: BASE, ...headers },
        body: JSON.stringify(body),
      }),
    );
    const text = await response.text();
    return { response, status: response.status, body: text ? JSON.parse(text) : null };
  };
  const send = (phoneNumber: unknown, ip = "41.0.0.1") =>
    post("/phone-number/send-otp", { phoneNumber }, { "x-forwarded-for": ip });
  const lastCode = () => /\d{6}/.exec(fake.sent.at(-1)?.message ?? "")?.[0] ?? "";
  const rows = (table: "user" | "verification" | "smsCounter") =>
    db.prepare(`select * from "${table}"`).all();
  return { auth, fake, logs, post, send, lastCode, rows };
}
