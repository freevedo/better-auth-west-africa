import { inspect } from "node:util";
import { createAuthClient } from "better-auth/client";
import { afterEach, describe, expect, expectTypeOf, it, vi } from "vitest";
import { westAfricaPhoneClient } from "./client.js";
import { SmsError, type SmsProvider } from "./sms-provider.js";
import { BASE, setup } from "./test-setup.js";
import type { WestAfricaPhoneOptions } from "./west-africa-phone.js";

async function setupSignIn(options?: Partial<WestAfricaPhoneOptions>) {
  const app = await setup(options);
  const signIn = async (sendTo: string, verifyAs = sendTo) => {
    await app.send(sendTo);
    return app.post("/phone-number/verify", { phoneNumber: verifyAs, code: app.lastCode() });
  };
  return { ...app, signIn };
}

const wrongCode = (code: string) => (code === "000000" ? "111111" : "000000");

afterEach(() => vi.useRealTimers());

describe("signing in", () => {
  it("gives one person one account, however they write their number", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    const { fake, rows, signIn } = await setupSignIn();
    const first = await signIn("70 12 34 56", "+22670123456");
    vi.setSystemTime(Date.now() + 31_000); // past the cooldown
    const second = await signIn("0022670123456");

    expect(first.status).toBe(200);
    expect(first.response.headers.get("set-cookie")).toContain("session_token");
    expect(second.body.user.id).toBe(first.body.user.id);
    expect(rows("user")).toHaveLength(1);
    expect(fake.sent.map((sms) => sms.to)).toEqual(["+22670123456", "+22670123456"]);
  });

  it("keeps the number out of the new user's name and email", async () => {
    const { signIn } = await setupSignIn();
    const { user } = (await signIn("70123456")).body;
    expect(user).toMatchObject({ name: "", phoneNumber: "+22670123456", emailVerified: false });
    expect(user.email).toMatch(/^[0-9a-f-]{36}@phone\.invalid$/);
  });

  it("works through auth.api too", async () => {
    const { auth, fake } = await setupSignIn();
    await auth.api.sendPhoneNumberOTP({ body: { phoneNumber: "70 12 34 56" } });
    expect(fake.sent[0]?.to).toBe("+22670123456");
  });

  it("accepts a Code once", async () => {
    const { post, lastCode, signIn } = await setupSignIn();
    await signIn("70123456");
    const again = await post("/phone-number/verify", { phoneNumber: "70123456", code: lastCode() });
    expect(again.status).toBe(400);
  });

  it.each([
    ["by default", {}, 3],
    ["when the app sets 1", { allowedAttempts: 1 }, 1],
    ["when the app sets 5", { allowedAttempts: 5 }, 5],
  ])("allows the set number of wrong guesses, %s", async (_, options, allowed) => {
    const guessThenVerify = async (wrongGuesses: number) => {
      const { post, lastCode, send } = await setupSignIn(options);
      const phoneNumber = "70123456";
      await send(phoneNumber);
      for (let i = 0; i < wrongGuesses; i++) {
        await post("/phone-number/verify", { phoneNumber, code: wrongCode(lastCode()) });
      }
      return (await post("/phone-number/verify", { phoneNumber, code: lastCode() })).status;
    };
    expect(await guessThenVerify(allowed - 1)).toBe(200);
    expect(await guessThenVerify(allowed)).toBe(403);
  });

  it.each([0, -1, 1.5, Number.NaN, "5", null])(
    "refuses %j as the number of guesses at start-up",
    async (allowedAttempts) => {
      const options = { allowedAttempts: allowedAttempts as number };
      await expect(setupSignIn(options)).rejects.toThrow("allowedAttempts");
    },
  );
});

it("still stops a user from changing their number without a Code", async () => {
  const { rows, post, signIn } = await setupSignIn();
  const { response } = await signIn("70123456");
  const cookie = response.headers.get("set-cookie")?.split(";")[0] ?? "";
  const result = await post("/update-user", { phoneNumber: "+22671000000" }, { cookie });
  expect(result.status).toBe(400);
  expect(result.body.code).toBe("PHONE_NUMBER_CANNOT_BE_UPDATED");
  expect(rows("user")[0]?.phoneNumber).toBe("+22670123456");
});

it.each(["+33612345678", "7012345", 70123456, undefined])(
  "refuses %j before sending or storing anything",
  async (phoneNumber) => {
    const { fake, rows, send } = await setupSignIn();
    const result = await send(phoneNumber);
    expect(result.status).toBe(400);
    expect(result.body.code).toBe("INVALID_PHONE_NUMBER");
    expect(fake.sent).toEqual([]);
    expect(rows("verification")).toEqual([]);
  },
);

it.each([
  "/sign-in/phone-number",
  "/phone-number/request-password-reset",
  "/phone-number/reset-password",
])("has no %s endpoint", async (path) => {
  const { post } = await setupSignIn();
  expect((await post(path, { phoneNumber: "+22670123456" })).status).toBe(404);
});

describe("the SMS", () => {
  it("is in French and names the app by default", async () => {
    const { fake, lastCode, send } = await setupSignIn();
    await send("70123456");
    expect(fake.sent[0]?.message).toBe(
      `MonApp : votre code est ${lastCode()}. Ne le partagez avec personne.`,
    );
  });

  it("can be replaced", async () => {
    const { fake, send } = await setupSignIn({ message: ({ code }) => `Your code is ${code}` });
    await send("70123456");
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
    const { logs, send } = await setupSignIn({ sms });
    const result = await send("70123456");
    expect(result.status).toBe(502);
    expect(result.body).toEqual({ code: "SMS_NOT_SENT", message: "SMS not sent, try again" });
    const logged = JSON.stringify(logs, (_, v) => (v instanceof Error ? v.stack : v));
    expect(logged).toContain("failed to send a Code");
    expect(logged).not.toContain("70123456");
    expect(logged).not.toContain("votre code");
  });

  it("is reported as TIMEOUT after 11 seconds without an answer, and never retried", async () => {
    const neverAnswers = vi.fn(() => new Promise<void>(() => {}));
    const { auth, logs, send } = await setupSignIn({ sms: { send: neverAnswers } });
    await auth.$context;
    vi.useFakeTimers();
    const pending = send("70123456");
    await vi.waitFor(() => expect(neverAnswers).toHaveBeenCalled());
    await vi.advanceTimersByTimeAsync(11_000);
    expect((await pending).status).toBe(502);
    expect(neverAnswers).toHaveBeenCalledOnce();
    expect(inspect(logs, { depth: null })).toContain("failed to send a Code: TIMEOUT");
  });

  const failing = (error: Error): SmsProvider => ({
    send: async () => {
      throw error;
    },
  });

  it("logs the reason of an SmsError, and nothing else from it", async () => {
    const { logs, send } = await setupSignIn({ sms: failing(new SmsError("REFUSED", 418)) });
    expect((await send("70123456")).status).toBe(502);
    const logged = inspect(logs, { depth: null });
    expect(logged).toContain("failed to send a Code: REFUSED'");
    expect(logged).not.toContain("418");
  });

  const secret = "+22670123456 123456";

  it.each([
    ["a plain error with a sensitive reason", Object.assign(new Error("no"), { reason: secret })],
    ["a plain error with a known reason", Object.assign(new Error("no"), { reason: "TIMEOUT" })],
    ["an SmsError with an unknown reason", new SmsError(secret as "REFUSED")],
  ])("logs no detail for %s", async (_, error) => {
    const { logs, send } = await setupSignIn({ sms: failing(error) });
    await send("70123456");
    const logged = inspect(logs, { depth: null });
    expect(logged).toContain("failed to send a Code'");
    expect(logged).not.toContain("70123456");
    expect(logged).not.toContain("TIMEOUT");
  });

  it("is hidden from the user by backgroundTasks, but its reason is still logged", async () => {
    const tasks: Promise<unknown>[] = [];
    const app = await setup(
      { sms: failing(new SmsError("RATE_LIMITED", 429)) },
      { advanced: { backgroundTasks: { handler: (task) => void tasks.push(task) } } },
    );
    expect((await app.send("70123456")).status).toBe(200);
    await Promise.allSettled(tasks);
    const logged = inspect(app.logs, { depth: null });
    expect(logged).toContain("failed to send a Code: RATE_LIMITED");
    expect(logged).not.toContain("70123456");
    expect(logged).not.toContain("votre code");
  });
});

it("accepts Providers that return a value and Providers that return nothing", () => {
  expectTypeOf<(to: string, message: string) => Promise<void>>().toExtend<SmsProvider["send"]>();
  expectTypeOf<
    (to: string, message: string) => Promise<{ reference?: string }>
  >().toExtend<SmsProvider["send"]>();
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
