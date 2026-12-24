import { betterAuth } from "better-auth";
import { memoryAdapter } from "better-auth/adapters/memory";
import { createAuthClient } from "better-auth/client";
import { afterEach, describe, expect, expectTypeOf, it, vi } from "vitest";
import { westAfricaPhoneClient } from "./client.js";
import { createFakeSmsProvider } from "./fake-sms-provider.js";
import type { SmsProvider } from "./sms-provider.js";
import { westAfricaPhone, type WestAfricaPhoneOptions } from "./west-africa-phone.js";

const BASE = "http://localhost:3000";

function setup(options: Partial<WestAfricaPhoneOptions> = {}) {
  const fake = createFakeSmsProvider();
  const db: Record<string, Record<string, unknown>[]> = {
    user: [],
    session: [],
    account: [],
    verification: [],
  };
  const logs: unknown[] = [];
  const auth = betterAuth({
    appName: "MonApp",
    baseURL: BASE,
    secret: "test-secret-that-is-long-enough-for-tests",
    database: memoryAdapter(db),
    logger: { log: (...args) => void logs.push(args) },
    plugins: [westAfricaPhone({ sms: fake, ...options })],
  });
  const post = async (path: string, body: unknown, cookie = "") => {
    const response = await auth.handler(
      new Request(`${BASE}/api/auth${path}`, {
        method: "POST",
        headers: { "content-type": "application/json", origin: BASE, cookie },
        body: JSON.stringify(body),
      }),
    );
    const text = await response.text();
    return { response, status: response.status, body: text ? JSON.parse(text) : null };
  };
  const lastCode = () => /\d{6}/.exec(fake.sent.at(-1)?.message ?? "")?.[0] ?? "";
  const signIn = async (sendTo: string, verifyAs = sendTo) => {
    await post("/phone-number/send-otp", { phoneNumber: sendTo });
    return post("/phone-number/verify", { phoneNumber: verifyAs, code: lastCode() });
  };
  return { auth, db, fake, logs, post, lastCode, signIn };
}

const wrongCode = (code: string) => (code === "000000" ? "111111" : "000000");

afterEach(() => vi.useRealTimers());

describe("signing in", () => {
  it("gives one person one account, however they write their number", async () => {
    const { db, fake, signIn } = setup();
    const first = await signIn("70 12 34 56", "+22670123456");
    const second = await signIn("0022670123456");

    expect(first.status).toBe(200);
    expect(first.response.headers.get("set-cookie")).toContain("session_token");
    expect(second.body.user.id).toBe(first.body.user.id);
    expect(db.user).toHaveLength(1);
    expect(fake.sent.map((sms) => sms.to)).toEqual(["+22670123456", "+22670123456"]);
  });

  it("keeps the number out of the new user's name and email", async () => {
    const { signIn } = setup();
    const { user } = (await signIn("70123456")).body;
    expect(user).toMatchObject({ name: "", phoneNumber: "+22670123456", emailVerified: false });
    expect(user.email).toMatch(/^[0-9a-f-]{36}@phone\.invalid$/);
  });

  it("works through auth.api too", async () => {
    const { auth, fake } = setup();
    await auth.api.sendPhoneNumberOTP({ body: { phoneNumber: "70 12 34 56" } });
    expect(fake.sent[0]?.to).toBe("+22670123456");
  });

  it("accepts a Code once", async () => {
    const { post, lastCode, signIn } = setup();
    await signIn("70123456");
    const again = await post("/phone-number/verify", { phoneNumber: "70123456", code: lastCode() });
    expect(again.status).toBe(400);
  });

  it("refuses even the right Code after three wrong ones", async () => {
    const { post, lastCode } = setup();
    await post("/phone-number/send-otp", { phoneNumber: "70123456" });
    const code = lastCode();
    for (let i = 0; i < 3; i++) {
      await post("/phone-number/verify", { phoneNumber: "70123456", code: wrongCode(code) });
    }
    const result = await post("/phone-number/verify", { phoneNumber: "70123456", code });
    expect(result.status).toBe(403);
  });
});

it("still stops a user from changing their number without a Code", async () => {
  const { db, post, signIn } = setup();
  const { response } = await signIn("70123456");
  const cookie = response.headers.get("set-cookie")?.split(";")[0];
  const result = await post("/update-user", { phoneNumber: "+22671000000" }, cookie);
  expect(result.status).toBe(400);
  expect(result.body.code).toBe("PHONE_NUMBER_CANNOT_BE_UPDATED");
  expect(db.user?.[0]?.phoneNumber).toBe("+22670123456");
});

it.each(["+33612345678", "7012345", 70123456, undefined])(
  "refuses %j before sending or storing anything",
  async (phoneNumber) => {
    const { db, fake, post } = setup();
    const result = await post("/phone-number/send-otp", { phoneNumber });
    expect(result.status).toBe(400);
    expect(result.body.code).toBe("INVALID_PHONE_NUMBER");
    expect(fake.sent).toEqual([]);
    expect(db.verification).toEqual([]);
  },
);

it.each([
  "/sign-in/phone-number",
  "/phone-number/request-password-reset",
  "/phone-number/reset-password",
])("has no %s endpoint", async (path) => {
  const { post } = setup();
  expect((await post(path, { phoneNumber: "+22670123456" })).status).toBe(404);
});

describe("the SMS", () => {
  it("is in French and names the app by default", async () => {
    const { fake, lastCode, post } = setup();
    await post("/phone-number/send-otp", { phoneNumber: "70123456" });
    expect(fake.sent[0]?.message).toBe(
      `MonApp : votre code est ${lastCode()}. Ne le partagez avec personne.`,
    );
  });

  it("can be replaced", async () => {
    const { fake, post } = setup({ message: ({ code }) => `Your code is ${code}` });
    await post("/phone-number/send-otp", { phoneNumber: "70123456" });
    expect(fake.sent[0]?.message).toMatch(/^Your code is \d{6}$/);
  });
});

describe("a failed send", () => {
  it("is reported without logging the number or the message", async () => {
    const sms: SmsProvider = {
      send: async (to, message) => {
        throw new Error(`rejected ${to}: ${message}`);
      },
    };
    const { logs, post } = setup({ sms });
    const result = await post("/phone-number/send-otp", { phoneNumber: "70123456" });
    expect(result.status).toBe(502);
    expect(result.body).toEqual({ code: "SMS_NOT_SENT", message: "SMS not sent, try again" });
    const logged = JSON.stringify(logs, (_, v) => (v instanceof Error ? v.stack : v));
    expect(logged).toContain("failed to send a Code");
    expect(logged).not.toContain("70123456");
    expect(logged).not.toContain("votre code");
  });

  it("is reported after 10 seconds without an answer, and never retried", async () => {
    const send = vi.fn(() => new Promise<void>(() => {}));
    const { auth, post } = setup({ sms: { send } });
    await auth.$context;
    vi.useFakeTimers();
    const pending = post("/phone-number/send-otp", { phoneNumber: "70123456" });
    await vi.waitFor(() => expect(send).toHaveBeenCalled());
    await vi.advanceTimersByTimeAsync(10_000);
    expect((await pending).status).toBe(502);
    expect(send).toHaveBeenCalledOnce();
  });
});

it("types the client with only the endpoints that exist", () => {
  const client = createAuthClient({ baseURL: BASE, plugins: [westAfricaPhoneClient()] });
  expectTypeOf(client.phoneNumber.sendOtp).toBeFunction();
  expectTypeOf(client.phoneNumber.verify).toBeFunction();
  expectTypeOf(client.phoneNumber).not.toHaveProperty("resetPassword");
  expectTypeOf(client.signIn).not.toHaveProperty("phoneNumber");
  type User = typeof client.$Infer.Session.user;
  expectTypeOf<User>().toHaveProperty("phoneNumber");
});
