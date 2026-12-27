import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { countUse, giveBackUse } from "./counter.js";
import { resolveLimits } from "./send-limits.js";
import { SmsError } from "./sms-provider.js";
import { setup } from "./test-setup.js";

const NOON = Date.UTC(2027, 0, 10, 12);
const wait = (seconds: number) => vi.setSystemTime(Date.now() + seconds * 1000);
const phone = (i: number) => `70${String(i).padStart(6, "0")}`;
const ip = (i: number) => `41.0.${Math.floor(i / 250)}.${(i % 250) + 1}`;

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"], now: NOON });
});
afterEach(() => vi.useRealTimers());

describe("one phone number", () => {
  it("waits 30 seconds between Codes, however the number is written", async () => {
    const { fake, send } = await setup();
    await send("70123456");
    wait(10);
    const early = await send("+226 70 12 34 56", "41.0.0.2");
    expect(early.status).toBe(429);
    expect(early.body).toMatchObject({ code: "SEND_LIMIT_REACHED", retryAfterSeconds: 20 });
    wait(20);
    expect((await send("70123456")).status).toBe(200);
    expect(fake.sent).toHaveLength(2);
  });

  it("keeps the Code already received valid when a resend is refused", async () => {
    const { lastCode, post, send } = await setup();
    await send("70123456");
    expect((await send("70123456")).status).toBe(429);
    const result = await post("/phone-number/verify", { phoneNumber: "70123456", code: lastCode() });
    expect(result.status).toBe(200);
  });

  it("gets 5 Codes an hour, even from different IPs", async () => {
    const { send } = await setup();
    for (let i = 0; i < 5; i++) {
      expect((await send("70123456", ip(i))).status).toBe(200);
      wait(31);
    }
    expect((await send("70123456", ip(9))).status).toBe(429);
    expect((await send("71000000", ip(9))).status).toBe(200);
    wait(60 * 60);
    expect((await send("70123456")).status).toBe(200);
  });
});

describe("one phone number over periods the app chooses", () => {
  const perNumber = [
    { codes: 6, seconds: 86_400 },
    { codes: 3, seconds: 600 },
  ];

  it("enforces 3 Codes per 10 minutes and 6 per day together", async () => {
    const { fake, lastCode, post, send } = await setup({ limits: { perNumber } });
    const sendThree = async () => {
      for (let i = 0; i < 3; i++) {
        expect((await send("70123456")).status).toBe(200);
        wait(60);
      }
    };

    await sendThree();
    const fourth = await send("70123456");
    expect(fourth.status).toBe(429);
    expect(fourth.body).toMatchObject({ code: "SEND_LIMIT_REACHED", retryAfterSeconds: 420 });
    expect(fake.sent).toHaveLength(3);
    const verify = { phoneNumber: "70123456", code: lastCode() };
    expect((await post("/phone-number/verify", verify)).status).toBe(200);

    // The refused request must not have used one of the day's 6.
    wait(420);
    await sendThree();
    wait(420);
    const seventh = await send("70123456");
    expect(seventh.body).toMatchObject({ retryAfterSeconds: 86_400 - 1200 });
    expect(fake.sent).toHaveLength(6);

    wait(86_400 - 1200);
    expect((await send("70123456")).status).toBe(200);
  });

  it("says to wait until every full period has room again", async () => {
    const { send } = await setup({ limits: { perNumber } });
    for (const pause of [60, 60, 600, 60, 60, 60]) {
      expect((await send("70123456")).status).toBe(200);
      wait(pause);
    }
    // Both periods are full: 10 minutes would not be enough, the day's 6 are used too.
    expect((await send("70123456")).body).toMatchObject({ retryAfterSeconds: 86_400 - 900 });
  });

  const statuses = async (app: Awaited<ReturnType<typeof setup>>, sends: number) => {
    const result: number[] = [];
    for (let i = 0; i < sends; i++) {
      result.push((await app.send("70123456")).status);
      wait(60);
    }
    return result;
  };

  it("replaces the 5 per hour default", async () => {
    const app = await setup({ limits: { perNumber: [{ codes: 6, seconds: 86_400 }] } });
    expect(await statuses(app, 7)).toEqual([200, 200, 200, 200, 200, 200, 429]);
  });

  it("keeps an hourly limit the app also sets", async () => {
    const app = await setup({
      limits: { perNumberPerHour: 2, perNumber: [{ codes: 3, seconds: 86_400 }] },
    });
    expect(await statuses(app, 3)).toEqual([200, 200, 429]);
    wait(3600);
    expect(await statuses(app, 2)).toEqual([200, 429]);
  });

  it.each([
    [2, 4],
    [4, 2],
  ])("takes the stricter of two hourly limits, %d and %d", async (perNumberPerHour, codes) => {
    const app = await setup({
      limits: { perNumberPerHour, perNumber: [{ codes, seconds: 3600 }] },
    });
    expect(await statuses(app, 3)).toEqual([200, 200, 429]);
  });

  it.each([
    ["an empty list", [], "limits.perNumber"],
    ["not a list", { codes: 3, seconds: 600 }, "limits.perNumber"],
    ["null", null, "limits.perNumber"],
    ["an empty entry", [null], "limits.perNumber[0].codes"],
    ["missing codes", [{ seconds: 600 }], "limits.perNumber[0].codes"],
    ["zero codes", [{ codes: 0, seconds: 600 }], "limits.perNumber[0].codes"],
    ["a mistyped period", [{ codes: 3, second: 600 }], "limits.perNumber[0].seconds"],
    ["a fractional period", [{ codes: 3, seconds: 1.5 }], "limits.perNumber[0].seconds"],
    [
      "a period given twice",
      [
        { codes: 3, seconds: 600 },
        { codes: 6, seconds: 600 },
      ],
      "must not repeat a period",
    ],
  ])("refuses %s at start-up", (_, value, message) => {
    expect(() => resolveLimits({ perNumber: value as [] })).toThrow(message);
  });
});

describe("one IP address", () => {
  // Better Auth's own limiter (10 per minute per IP) is off outside production.
  it("gets 20 Codes an hour, and once blocked cannot use up someone's number", async () => {
    const { send } = await setup();
    for (let i = 0; i < 20; i++) expect((await send(phone(i))).status).toBe(200);
    expect((await send("71000000")).status).toBe(429);
    expect((await send("71000000", "41.0.0.2")).status).toBe(200);
  });

  it("does not lose allowance to resends made too early", async () => {
    const { send } = await setup({ limits: { perIpPerHour: 2 } });
    await send("70123456");
    await send("70123456");
    await send("70123456");
    expect((await send("71000000")).status).toBe(200);
  });

  it("is not limited when the app turned IP tracking off", async () => {
    const { send } = await setup(
      { limits: { perIpPerHour: 1 } },
      { advanced: { ipAddress: { disableIpTracking: true } } },
    );
    await send(phone(1));
    expect((await send(phone(2))).status).toBe(200);
  });
});

describe("the Daily Cap", () => {
  it("stops everyone, alerts once, and lifts at midnight UTC", async () => {
    const onDailyCapReached = vi.fn();
    const { fake, logs, rows, send } = await setup({ limits: { dailyCap: 2 }, onDailyCapReached });
    await send(phone(1));
    expect(onDailyCapReached).not.toHaveBeenCalled();
    await send(phone(2));
    const refused = await send(phone(3));
    await send(phone(4));

    expect(refused.status).toBe(503);
    expect(refused.body).toMatchObject({
      code: "DAILY_CAP_REACHED",
      retryAfterSeconds: 12 * 60 * 60,
    });
    expect(fake.sent).toHaveLength(2);
    expect(rows("verification")).toHaveLength(2);
    expect(onDailyCapReached).toHaveBeenCalledOnce();
    expect(JSON.stringify(logs)).toContain("Daily Cap of 2 SMS reached");

    wait(12 * 60 * 60);
    expect((await send(phone(5))).status).toBe(200);
    // The new day also cleared yesterday's counters: cap, IP, cooldown and number are left.
    expect(rows("smsCounter")).toHaveLength(4);
  });

  it("holds when many people ask at the same moment", async () => {
    const { fake, send } = await setup({ limits: { dailyCap: 3 } });
    const results = await Promise.all(Array.from({ length: 30 }, (_, i) => send(phone(i), ip(i))));
    expect(results.filter((r) => r.status === 200)).toHaveLength(3);
    expect(results.filter((r) => r.status === 503)).toHaveLength(27);
    expect(fake.sent).toHaveLength(3);
  });

  it("counts a failed send, which may still have been charged", async () => {
    const sms = { send: vi.fn(async () => Promise.reject(new Error("down"))) };
    const { send } = await setup({ sms, limits: { dailyCap: 1 } });
    expect((await send(phone(1))).status).toBe(502);
    expect((await send(phone(2))).status).toBe(503);
  });

  it("still sends the last SMS when the alert fails", async () => {
    const onDailyCapReached = () => Promise.reject(new Error("mail is down"));
    const { send } = await setup({ limits: { dailyCap: 1 }, onDailyCapReached });
    expect((await send(phone(1))).status).toBe(200);
  });
});

describe("a failed send given back", () => {
  const strict = { refundFailedSends: true, perNumberPerHour: 1, perIpPerHour: 1 };

  /** A Provider whose next sends do what the test says; the others succeed. */
  function scripted() {
    const script: (() => Promise<void>)[] = [];
    const attempt = vi.fn((_to: string, _message: string) => script.shift()?.() ?? Promise.resolve());
    const fail = () => script.push(() => Promise.reject(new SmsError("PROVIDER_ERROR")));
    const hang = () => {
      let reject = () => {};
      script.push(
        () =>
          new Promise<void>((_, r) => {
            reject = () => r(new SmsError("PROVIDER_ERROR"));
          }),
      );
      return () => reject();
    };
    return { sms: { send: attempt }, attempt, fail, hang };
  }

  it("lets the same number and IP address try again at once", async () => {
    const provider = scripted();
    const { send } = await setup({ sms: provider.sms, limits: strict });
    provider.fail();
    expect((await send("70123456")).status).toBe(502);
    expect((await send("70123456")).status).toBe(200);
    expect((await send("70123456")).status).toBe(429);
  });

  it("includes a timeout", async () => {
    const provider = scripted();
    const { auth, send } = await setup({ sms: provider.sms, limits: strict });
    await auth.$context;
    vi.useFakeTimers({ now: NOON });
    provider.hang();
    const pending = send("70123456");
    await vi.waitFor(() => expect(provider.attempt).toHaveBeenCalled());
    await vi.advanceTimersByTimeAsync(11_000);
    expect((await pending).status).toBe(502);
    expect((await send("70123456")).status).toBe(200);
  });

  it.each([undefined, false])("is not given back when refundFailedSends is %s", async (value) => {
    const provider = scripted();
    const limits = value === undefined ? {} : { refundFailedSends: value };
    const { send } = await setup({ sms: provider.sms, limits });
    provider.fail();
    await send("70123456");
    expect((await send("70123456")).body).toMatchObject({ retryAfterSeconds: 30 });
  });

  it("still counts toward the Daily Cap", async () => {
    const provider = scripted();
    const { send } = await setup({ sms: provider.sms, limits: { ...strict, dailyCap: 2 } });
    provider.fail();
    provider.fail();
    expect((await send("70123456")).status).toBe(502);
    expect((await send("70123456")).status).toBe(502);
    expect((await send("70123456")).body.code).toBe("DAILY_CAP_REACHED");
    expect(provider.attempt).toHaveBeenCalledTimes(2);
  });

  it("leaves the earlier Codes of the same window counted", async () => {
    const provider = scripted();
    const limits = { refundFailedSends: true, perNumber: [{ codes: 2, seconds: 600 }] };
    const { send } = await setup({ sms: provider.sms, limits });
    const statuses: number[] = [];
    for (let i = 0; i < 4; i++) {
      if (i === 1) provider.fail();
      statuses.push((await send("70123456")).status);
      wait(30);
    }
    expect(statuses).toEqual([200, 502, 200, 429]);
  });

  it("gives the next Code a full cooldown", async () => {
    const provider = scripted();
    const { send } = await setup({ sms: provider.sms, limits: { refundFailedSends: true } });
    provider.fail();
    await send("70123456");
    wait(10);
    expect((await send("70123456")).status).toBe(200);
    expect((await send("70123456")).body).toMatchObject({ retryAfterSeconds: 30 });
  });

  it("does not touch a window that restarted while the send was failing", async () => {
    const provider = scripted();
    const { send } = await setup({ sms: provider.sms, limits: strict });
    const failLate = provider.hang();
    const first = send("70123456");
    await vi.waitFor(() => expect(provider.attempt).toHaveBeenCalled());
    wait(3600);
    expect((await send("70123456")).status).toBe(200);
    failLate();
    expect((await first).status).toBe(502);

    const cooling = await send("70123456", "41.0.0.2");
    expect(cooling.body).toMatchObject({ retryAfterSeconds: 30 });
    wait(31);
    const sameNumber = await send("70123456", "41.0.0.2");
    expect(sameNumber.body).toMatchObject({ retryAfterSeconds: 3600 - 31 });
    const sameIp = await send("70000001");
    expect(sameIp.body).toMatchObject({ retryAfterSeconds: 3600 - 31 });
  });

  it("never lets parallel requests pass a limit", async () => {
    let calls = 0;
    let delivered = 0;
    const sms = {
      send: async () => {
        if (calls++ % 2 === 0) throw new SmsError("PROVIDER_ERROR");
        delivered++;
      },
    };
    const { send } = await setup({ sms, limits: { refundFailedSends: true, perIpPerHour: 3 } });
    for (let round = 0; round < 4; round++) {
      await Promise.all(Array.from({ length: 10 }, (_, i) => send(phone(round * 10 + i))));
      expect(delivered).toBeLessThanOrEqual(3);
    }
    expect(delivered).toBe(3);
  });

  // The cooldown stops parallel sends to one number at the plugin, so its counter is raced itself.
  it("never lets new sends pass a number's limit while others are given back", async () => {
    const { auth } = await setup();
    const context = await auth.$context;
    const adapter = context.adapter as unknown as Parameters<typeof countUse>[0];
    const limit = { key: "number:raced", max: 3, expiresAt: NOON + 600_000 };
    let held = 0;
    let mostHeld = 0;
    let refunds = 0;
    const send = async (fails: boolean) => {
      const use = await countUse(adapter, limit);
      if (!use) return;
      mostHeld = Math.max(mostHeld, ++held);
      if (!fails) return;
      await Promise.resolve();
      held--;
      refunds++;
      await giveBackUse(adapter, use);
    };
    for (let round = 0; round < 5; round++) {
      // Failing sends first, so their refunds overlap the new sends behind them.
      await Promise.all(Array.from({ length: 12 }, (_, i) => send(i < 3 || i % 2 === 0)));
    }
    expect(refunds).toBeGreaterThan(3);
    expect(mostHeld).toBe(3);
  });

  it("works for auth.api calls without a request or headers", async () => {
    const provider = scripted();
    const { auth } = await setup({ sms: provider.sms, limits: strict });
    const send = () => auth.api.sendPhoneNumberOTP({ body: { phoneNumber: "70123456" } });
    provider.fail();
    await expect(send()).rejects.toThrow("SMS not sent");
    await expect(send()).resolves.toBeDefined();
  });

  it("works with backgroundTasks", async () => {
    const provider = scripted();
    const tasks: Promise<unknown>[] = [];
    const { send } = await setup(
      { sms: provider.sms, limits: strict },
      { advanced: { backgroundTasks: { handler: (task) => void tasks.push(task) } } },
    );
    provider.fail();
    await send("70123456");
    await Promise.allSettled(tasks);
    expect((await send("70123456")).status).toBe(200);
  });

  it("still reports SMS_NOT_SENT when giving back fails", async () => {
    const provider = scripted();
    const { auth, logs, send } = await setup({ sms: provider.sms, limits: strict });
    const { adapter } = await auth.$context;
    vi.spyOn(adapter, "deleteMany").mockRejectedValue(new Error("database is down"));
    provider.fail();
    const result = await send("70123456");
    expect(result.body.code).toBe("SMS_NOT_SENT");
    const logged = JSON.stringify(logs);
    expect(logged).toContain("Giving back a failed send");
    expect(logged).not.toContain("70123456");
  });

  it.each(["true", 1, null])("refuses %j as refundFailedSends at start-up", (value) => {
    const limits = { refundFailedSends: value as unknown as boolean };
    expect(() => resolveLimits(limits)).toThrow("limits.refundFailedSends");
  });
});

it("sends one SMS when the same number is requested many times at once", async () => {
  const { fake, send } = await setup();
  await Promise.all(Array.from({ length: 10 }, (_, i) => send("70123456", ip(i))));
  expect(fake.sent).toHaveLength(1);
});

it("stores no phone number or IP address in the counters", async () => {
  const { rows, send } = await setup();
  await send("70123456", "41.0.0.1");
  const stored = JSON.stringify(rows("smsCounter"));
  expect(rows("smsCounter")).toHaveLength(4);
  expect(stored).not.toContain("70123456");
  expect(stored).not.toContain("41.0.0.1");
});

it.each([0, -1, 1.5, Number.NaN])("refuses %d as a limit", (dailyCap) => {
  expect(() => resolveLimits({ dailyCap })).toThrow("limits.dailyCap");
});
