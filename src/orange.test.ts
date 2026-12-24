import { inspect } from "node:util";
import { afterEach, describe, expect, expectTypeOf, it, vi } from "vitest";
import { type Balance, createOrangeSmsProvider, SmsError } from "./orange.js";
import type { SmsProvider } from "./sms-provider.js";
import { setup } from "./test-setup.js";

const TO = "+22670123456";
const TEXT = "Code 123456";
const TOKEN_URL = "https://api.orange.com/oauth/v3/token";
const SEND_URL = "https://api.orange.com/smsmessaging/v1/outbound/tel%3A%2B2260000/requests";
const REFERENCE = `${SEND_URL}/ref-1`;
const CONTRACTS_URL = "https://api.orange.com/sms/admin/v1/contracts?country=BFA";
const NOW = "2026-03-10T12:00:00.000Z";
const NEXT_MONTH = "2026-04-10T12:00:00.000Z";
const credentials = { clientId: "id", clientSecret: "client-secret-value" };

/** One simulated answer: a response, a network failure or silence. */
type Answer = (signal: AbortSignal) => Response | Promise<Response>;

const token =
  (value = "tok"): Answer =>
  () =>
    Response.json({ access_token: value, expires_in: "3600" });
const accepted: Answer = () =>
  Response.json({ outboundSMSMessageRequest: { resourceURL: REFERENCE } }, { status: 201 });
const refused =
  (status: number, body: unknown = {}): Answer =>
  () =>
    Response.json(body, { status });
const networkDown: Answer = () => {
  throw new TypeError("fetch failed");
};
const silence: Answer = () => new Promise<Response>(() => {});
/** Headers arrive, then the body stalls until the request is aborted, as with a real fetch. */
const stalledBody =
  (status: number): Answer =>
  (signal) => {
    const body = new ReadableStream({
      start(stream) {
        signal.addEventListener("abort", () => stream.error(signal.reason));
      },
    });
    return new Response(body, { status });
  };

/** Replaces fetch with Orange answers given in order. Anything unexpected fails the test. */
function orange(...answers: Answer[]) {
  const calls: { url: string; init: RequestInit }[] = [];
  vi.stubGlobal("fetch", (url: string, init: RequestInit) => {
    calls.push({ url, init });
    const known =
      url === TOKEN_URL ||
      url === CONTRACTS_URL ||
      url.startsWith("https://api.orange.com/smsmessaging/");
    const answer = known ? answers.shift() : undefined;
    if (!answer) throw new Error(`unexpected fetch: ${url}`);
    return new Promise<Response>((resolve, reject) => {
      init.signal?.addEventListener("abort", () => reject(init.signal?.reason));
      // Not `resolve(promise)`: that would lock the outcome and ignore a later abort.
      new Promise<Response>((done) => done(answer(init.signal as AbortSignal))).then(resolve, reject);
    });
  });
  const tokenRequests = () => calls.filter((call) => call.url === TOKEN_URL).length;
  const sent = (index = 1) => JSON.parse(String(calls[index]?.init.body)).outboundSMSMessageRequest;
  return { calls, tokenRequests, sent };
}

const provider = (options: { senderAddress?: string; senderName?: string } = {}) =>
  createOrangeSmsProvider({ ...credentials, ...options });

const failure = (promise: Promise<unknown>) =>
  promise.then(
    () => expect.fail("the send succeeded"),
    (error: unknown) => error as SmsError,
  );

/** One element of Orange's contracts answer. */
const contract = (fields: Record<string, unknown> = {}) => ({
  id: "contract-1",
  type: "SELFSERVICE",
  developerId: "developer-id-value",
  country: "BFA",
  offerName: "SMS_OCB",
  availableUnits: 500,
  status: "ACTIVE",
  expirationDate: NEXT_MONTH,
  ...fields,
});
const contracts =
  (...list: unknown[]): Answer =>
  () =>
    Response.json(list);

/** The Balance at NOW when Orange lists these contracts. */
function balanceFor(...list: unknown[]) {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date(NOW));
  orange(token(), contracts(...list));
  return provider().checkBalance();
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe("a send", () => {
  it("gets a token, sends the SMS and returns Orange's reference", async () => {
    const { calls, sent } = orange(token(), accepted);

    await expect(provider().send(TO, TEXT)).resolves.toEqual({ reference: REFERENCE });

    expect(calls.map((call) => [call.init.method, call.url])).toEqual([
      ["POST", TOKEN_URL],
      ["POST", SEND_URL],
    ]);
    expect(calls[0]?.init.headers).toEqual({
      Authorization: `Basic ${Buffer.from("id:client-secret-value").toString("base64")}`,
      "Content-Type": "application/x-www-form-urlencoded",
    });
    expect(calls[0]?.init.body).toBe("grant_type=client_credentials");
    expect(calls.map((call) => call.init.redirect)).toEqual(["manual", "manual"]);
    expect(calls[1]?.init.headers).toEqual({
      Authorization: "Bearer tok",
      "Content-Type": "application/json",
    });
    expect(sent()).toStrictEqual({
      address: "tel:+22670123456",
      senderAddress: "tel:+2260000",
      outboundSMSTextMessage: { message: TEXT },
    });
  });

  it("shows the Sender Name when one is given", async () => {
    const { sent } = orange(token(), accepted);
    await provider({ senderName: "MonApp" }).send(TO, TEXT);
    expect(sent().senderName).toBe("MonApp");
  });

  it("treats empty options, as from an empty .env line, as absent", async () => {
    const { calls, sent } = orange(token(), accepted);
    await provider({ senderAddress: "", senderName: "" }).send(TO, TEXT);
    expect(calls[1]?.url).toBe(SEND_URL);
    expect(sent()).not.toHaveProperty("senderName");
  });

  it.each(["tel:+22670000000", "+22670000000"])(
    "sends from the contract's address %s",
    async (senderAddress) => {
      const { calls, sent } = orange(token(), accepted);
      await provider({ senderAddress }).send(TO, TEXT);
      expect(calls[1]?.url).toBe(
        "https://api.orange.com/smsmessaging/v1/outbound/tel%3A%2B22670000000/requests",
      );
      expect(sent().senderAddress).toBe("tel:+22670000000");
    },
  );

  it.each([
    ["not JSON", () => new Response("<html>", { status: 201 })],
    ["empty", () => new Response(null, { status: 201 })],
    ["null", () => Response.json(null, { status: 201 })],
    ["without a reference", () => Response.json({}, { status: 201 })],
  ])("succeeds without a reference when the 201 body is %s", async (_, answer) => {
    orange(token(), answer);
    await expect(provider().send(TO, TEXT)).resolves.toStrictEqual({});
  });

  it("succeeds without a reference when the 201 body stalls past the deadline", async () => {
    vi.useFakeTimers();
    orange(token(), stalledBody(201));
    const result = expect(provider().send(TO, TEXT)).resolves.toStrictEqual({});
    await vi.advanceTimersByTimeAsync(10_000);
    await result;
  });
});

describe("the access token", () => {
  it("is reused until 60 seconds before it expires", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    const { tokenRequests } = orange(token(), accepted, accepted, token("tok2"), accepted);
    const sms = provider();
    await sms.send(TO, TEXT);

    vi.setSystemTime(Date.now() + 3_539_000);
    await sms.send(TO, TEXT);
    expect(tokenRequests()).toBe(1);

    vi.setSystemTime(Date.now() + 1_000);
    await sms.send(TO, TEXT);
    expect(tokenRequests()).toBe(2);
  });

  it("is replaced once when Orange refuses it, and the send is repeated", async () => {
    const { calls } = orange(token(), refused(401, { code: 42 }), token("tok2"), accepted);
    await expect(provider().send(TO, TEXT)).resolves.toEqual({ reference: REFERENCE });
    expect(calls).toHaveLength(4);
    expect(calls[3]?.init.headers).toMatchObject({ Authorization: "Bearer tok2" });
  });

  it("is replaced when a cached one is refused on a later send", async () => {
    const { calls, tokenRequests } = orange(token(), accepted, refused(401), token("tok2"), accepted);
    const sms = provider();
    await sms.send(TO, TEXT);

    await expect(sms.send(TO, TEXT)).resolves.toEqual({ reference: REFERENCE });

    expect(tokenRequests()).toBe(2);
    expect(calls[4]?.init.headers).toMatchObject({ Authorization: "Bearer tok2" });
  });

  it("is not asked for a third time when the new one is refused too", async () => {
    const { calls } = orange(token(), refused(401), token("tok2"), refused(401));
    const error = await failure(provider().send(TO, TEXT));
    expect(error).toMatchObject({ reason: "CREDENTIALS_REFUSED", status: 401 });
    expect(calls).toHaveLength(4);
  });
});

describe("a failed send", () => {
  it.each([
    ["the network fails", networkDown, "NETWORK_ERROR", undefined],
    ["Orange has a server error", refused(503), "PROVIDER_ERROR", 503],
    ["Orange limits the rate", refused(429, { code: 53 }), "RATE_LIMITED", 429],
    ["Orange limits the rate with a 403", refused(403, { code: 53 }), "RATE_LIMITED", 403],
    ["Orange forbids it", refused(403, { code: 50 }), "REFUSED", 403],
    ["Orange answers something else", refused(404), "REFUSED", 404],
    ["Orange redirects", refused(307), "REFUSED", 307],
    ["a requestError comes without a Sender Name", refused(400, { requestError: {} }), "REFUSED", 400],
  ])("is not repeated when %s", async (_, answer, reason, status) => {
    const { calls } = orange(token(), answer);
    const error = await failure(provider().send(TO, TEXT));
    expect(error).toBeInstanceOf(SmsError);
    expect(error).toMatchObject({ reason, status });
    expect(calls).toHaveLength(2);
  });

  it.each([
    ["a requestError", { requestError: {} }, "SENDER_NAME_REFUSED"],
    ["no requestError", { code: 1 }, "REFUSED"],
  ])("with a Sender Name, reads a 400 with %s as %s", async (_, body, reason) => {
    orange(token(), refused(400, body));
    const error = await failure(provider({ senderName: "MonApp" }).send(TO, TEXT));
    expect(error).toMatchObject({ reason, status: 400 });
  });

  it.each([
    ["answers 400", refused(400), "CREDENTIALS_REFUSED", 400],
    ["answers 401", refused(401), "CREDENTIALS_REFUSED", 401],
    ["answers 403", refused(403), "CREDENTIALS_REFUSED", 403],
    ["limits the rate with a 403", refused(403, { code: 53 }), "RATE_LIMITED", 403],
    ["limits the rate", refused(429), "RATE_LIMITED", 429],
    ["has a server error", refused(500), "PROVIDER_ERROR", 500],
    ["answers something else", refused(404), "REFUSED", 404],
    ["gives no token", refused(200), "PROVIDER_ERROR", 200],
    ["answers unreadably", () => new Response("<html>"), "PROVIDER_ERROR", 200],
    ["cannot be reached", networkDown, "NETWORK_ERROR", undefined],
  ])("stops at the token request when Orange %s", async (_, answer, reason, status) => {
    const { calls } = orange(answer);
    const error = await failure(provider().send(TO, TEXT));
    expect(error).toMatchObject({ reason, status });
    expect(calls).toHaveLength(1);
  });

  it.each([
    ["the token request", [silence], 1],
    ["the send", [token(), silence], 2],
    ["the body of the token answer", [stalledBody(200)], 1],
    ["the body of a refusal", [token(), stalledBody(400)], 2],
  ])("stops after 10 seconds without an answer to %s", async (_, answers, requests) => {
    vi.useFakeTimers();
    const { calls } = orange(...answers);
    const error = failure(provider().send(TO, TEXT));
    await vi.advanceTimersByTimeAsync(10_000);
    expect(await error).toMatchObject({ reason: "TIMEOUT", status: undefined });
    expect(calls).toHaveLength(requests);
  });

  it("gives the whole send one deadline, token included", async () => {
    vi.useFakeTimers();
    const slowToken: Answer = () =>
      new Promise((resolve) => setTimeout(() => resolve(Response.json({ access_token: "tok", expires_in: "3600" })), 6_000));
    orange(slowToken, silence);
    let settled = false;
    const error = failure(provider().send(TO, TEXT)).finally(() => (settled = true));
    await vi.advanceTimersByTimeAsync(9_999);
    expect(settled).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    expect(settled).toBe(true);
    expect((await error).reason).toBe("TIMEOUT");
  });

  it("carries nothing sensitive", async () => {
    const echo = { requestError: { text: `${TO} ${TEXT} tok-secret client-secret-value` } };
    orange(token("tok-secret"), refused(400, echo));
    const error = await failure(provider({ senderName: "MonApp" }).send(TO, TEXT));
    const shown = [inspect(error, { depth: null }), error.stack, error.message].join("\n");
    expect(error.message).toBe("SMS provider error: SENDER_NAME_REFUSED (HTTP 400)");
    for (const secret of ["70123456", "123456", "tok-secret", "client-secret-value"]) {
      expect(shown).not.toContain(secret);
    }
  });
});

it("signs a user in with a Code sent through Orange", async () => {
  const { sent } = orange(token(), accepted);
  const app = await setup({ sms: provider() });
  await app.send("70 12 34 56");
  const code = /\d{6}/.exec(sent().outboundSMSTextMessage.message)?.[0];

  const result = await app.post("/phone-number/verify", { phoneNumber: "70123456", code });

  expect(result.status).toBe(200);
  expect(result.response.headers.get("set-cookie")).toContain("session_token");
});

it("tells the user the Code was sent when Orange accepts it but its answer stalls", async () => {
  const { calls } = orange(token(), stalledBody(201));
  const app = await setup({ sms: provider() });
  await app.auth.$context;
  vi.useFakeTimers();
  const pending = app.send("70123456");
  await vi.waitFor(() => expect(calls).toHaveLength(2));
  await vi.advanceTimersByTimeAsync(11_000);
  expect((await pending).status).toBe(200);
});

it("is a Provider whose send returns the reference", () => {
  expectTypeOf(provider()).toExtend<SmsProvider>();
  expectTypeOf(provider().send).returns.resolves.toEqualTypeOf<{ reference?: string }>();
});

describe("a balance check", () => {
  it("returns the SMS left and the expiry date, asking Orange with a bare GET", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date(NOW));
    const { calls } = orange(token(), contracts(contract()));

    await expect(provider().checkBalance()).resolves.toStrictEqual({
      smsLeft: 500,
      expiresAt: new Date(NEXT_MONTH),
      warnings: [],
    });

    expect(calls.map((call) => call.url)).toEqual([TOKEN_URL, CONTRACTS_URL]);
    expect(calls[1]?.init.method).toBe("GET");
    expect(calls[1]?.init.body).toBeUndefined();
    expect(calls[1]?.init.headers).toEqual({ Authorization: "Bearer tok" });
    expect(calls[1]?.init.redirect).toBe("manual");
  });
});

describe("a Balance warning", () => {
  it.each([
    [100, []],
    [99, ["LOW"]],
    [0, ["LOW"]],
  ])("for %i SMS left is %j", async (availableUnits, warnings) => {
    await expect(balanceFor(contract({ availableUnits }))).resolves.toStrictEqual({
      smsLeft: availableUnits,
      expiresAt: new Date(NEXT_MONTH),
      warnings,
    });
  });

  it.each([
    ["just inside 3 days", "2026-03-13T11:59:59.999Z", ["EXPIRES_SOON"]],
    ["in exactly 3 days", "2026-03-13T12:00:00.000Z", ["EXPIRES_SOON"]],
    ["just after 3 days", "2026-03-13T12:00:00.001Z", []],
  ])("for a Bundle that expires %s is %j", async (_, expirationDate, warnings) => {
    await expect(balanceFor(contract({ expirationDate }))).resolves.toStrictEqual({
      smsLeft: 500,
      expiresAt: new Date(expirationDate),
      warnings,
    });
  });

  it("can be both at once", async () => {
    const balance = balanceFor(
      contract({ availableUnits: 5, expirationDate: "2026-03-11T12:00:00.000Z" }),
    );
    await expect(balance).resolves.toMatchObject({ warnings: ["LOW", "EXPIRES_SOON"] });
  });
});

describe("a Balance with no usable Bundle", () => {
  it.each([
    ["Orange lists no contract", []],
    ["there are only other countries", [contract({ country: "CIV" }), contract({ country: "SEN" })]],
  ])("is NO_BUNDLE when %s", async (_, list) => {
    await expect(balanceFor(...list)).resolves.toStrictEqual({
      smsLeft: 0,
      expiresAt: null,
      warnings: ["NO_BUNDLE"],
    });
  });

  it.each([
    ["expires right now", NOW, "ACTIVE"],
    ["is past its date", "2026-03-01T12:00:00.000Z", "ACTIVE"],
    ["has the EXPIRED status despite a future date", NEXT_MONTH, "EXPIRED"],
  ])("is EXPIRED when the Bundle %s", async (_, expirationDate, status) => {
    await expect(balanceFor(contract({ expirationDate, status }))).resolves.toStrictEqual({
      smsLeft: 0,
      expiresAt: new Date(expirationDate),
      warnings: ["EXPIRED"],
    });
  });

  it("is not caused by an unknown status: the date and units decide", async () => {
    await expect(balanceFor(contract({ status: "SUSPENDED" }))).resolves.toMatchObject({
      smsLeft: 500,
      warnings: [],
    });
  });
});

describe("a Balance from several contracts", () => {
  const soon = "2026-03-12T12:00:00.000Z";
  const past = "2026-03-01T12:00:00.000Z";

  it.each([
    [
      "reports only Burkina Faso",
      [
        contract({ country: "CIV", availableUnits: 9000, expirationDate: soon }),
        contract({ availableUnits: 200 }),
        contract({ country: "SEN", availableUnits: null, expirationDate: null }),
      ],
      { smsLeft: 200, expiresAt: new Date(NEXT_MONTH), warnings: [] },
    ],
    [
      "adds the SMS left and takes the earliest date",
      [contract({ availableUnits: 60 }), contract({ availableUnits: 70, expirationDate: soon })],
      { smsLeft: 130, expiresAt: new Date(soon), warnings: ["EXPIRES_SOON"] },
    ],
    [
      "ignores an expired one",
      [contract({ availableUnits: 900, expirationDate: past }), contract({ availableUnits: 150 })],
      { smsLeft: 150, expiresAt: new Date(NEXT_MONTH), warnings: [] },
    ],
    [
      "ignores the date of an empty one, and negative units",
      [
        contract({ availableUnits: 0, expirationDate: soon }),
        contract({ availableUnits: -20, expirationDate: soon }),
        contract({ availableUnits: 150 }),
      ],
      { smsLeft: 150, expiresAt: new Date(NEXT_MONTH), warnings: [] },
    ],
    [
      "ignores one marked EXPIRED despite a future date",
      [contract({ availableUnits: 900, status: "EXPIRED" }), contract({ availableUnits: 150 })],
      { smsLeft: 150, expiresAt: new Date(NEXT_MONTH), warnings: [] },
    ],
    [
      "takes the earliest date when none has SMS left",
      [contract({ availableUnits: 0 }), contract({ availableUnits: 0, expirationDate: soon })],
      { smsLeft: 0, expiresAt: new Date(soon), warnings: ["LOW", "EXPIRES_SOON"] },
    ],
    [
      "gives the latest date when all have expired",
      [
        contract({ expirationDate: "2026-02-01T12:00:00.000Z" }),
        contract({ expirationDate: past }),
        contract({ expirationDate: "2026-01-01T12:00:00.000Z" }),
      ],
      { smsLeft: 0, expiresAt: new Date(past), warnings: ["EXPIRED"] },
    ],
  ])("%s", async (_, list, balance) => {
    await expect(balanceFor(...list)).resolves.toStrictEqual(balance);
  });
});

describe("an unusable contracts answer", () => {
  const body =
    (value: unknown): Answer =>
    () =>
      Response.json(value);

  it.each([
    ["not an array", body({ contracts: [] })],
    ["a null element", body([null])],
    ["an element without a country", body([contract({ country: undefined })])],
    ["null units", body([contract({ availableUnits: null })])],
    ["units as a string", body([contract({ availableUnits: "500" })])],
    ["missing units", body([contract({ availableUnits: undefined })])],
    ["a null date", body([contract({ expirationDate: null })])],
    ["an invalid date", body([contract({ expirationDate: "not a date" })])],
    ["a missing date", body([contract({ expirationDate: undefined })])],
    ["a date that is a number", body([contract({ expirationDate: 2027 })])],
    [
      "a broken expired contract beside a good one",
      body([contract(), contract({ status: "EXPIRED", availableUnits: null })]),
    ],
    ["unreadable", () => new Response("<html>")],
  ])("is a PROVIDER_ERROR when it is %s", async (_, answer) => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date(NOW));
    const { calls } = orange(token(), answer);
    const error = await failure(provider().checkBalance());
    expect(error).toBeInstanceOf(SmsError);
    expect(error).toMatchObject({ reason: "PROVIDER_ERROR", status: 200 });
    expect(calls).toHaveLength(2);
  });
});

describe("a failed balance check", () => {
  it("repeats once with a new token after a 401", async () => {
    const { calls } = orange(token(), refused(401), token("tok2"), contracts());
    await expect(provider().checkBalance()).resolves.toMatchObject({ warnings: ["NO_BUNDLE"] });
    expect(calls).toHaveLength(4);
    expect(calls[3]?.init.headers).toEqual({ Authorization: "Bearer tok2" });
  });

  it("gives up after a second 401", async () => {
    const { calls } = orange(token(), refused(401), token("tok2"), refused(401));
    const error = await failure(provider().checkBalance());
    expect(error).toMatchObject({ reason: "CREDENTIALS_REFUSED", status: 401 });
    expect(calls).toHaveLength(4);
  });

  it("shares its token with send", async () => {
    const { calls, tokenRequests } = orange(token(), accepted, contracts());
    const sms = provider();
    await sms.send(TO, TEXT);
    await sms.checkBalance();
    expect(tokenRequests()).toBe(1);
    expect(calls).toHaveLength(3);
  });

  it.each([
    ["the network fails", networkDown, "NETWORK_ERROR", undefined],
    ["Orange has a server error", refused(503), "PROVIDER_ERROR", 503],
    ["Orange limits the rate", refused(429), "RATE_LIMITED", 429],
    ["Orange answers a 404, which is not NO_BUNDLE", refused(404), "REFUSED", 404],
    ["a requestError comes, even with a Sender Name", refused(400, { requestError: {} }), "REFUSED", 400],
  ])("is not repeated when %s", async (_, answer, reason, status) => {
    const { calls } = orange(token(), answer);
    const error = await failure(provider({ senderName: "MonApp" }).checkBalance());
    expect(error).toBeInstanceOf(SmsError);
    expect(error).toMatchObject({ reason, status });
    expect(calls).toHaveLength(2);
  });

  it.each([
    ["the token request", [silence], 1],
    ["the contracts request", [token(), silence], 2],
    ["the body of the answer", [token(), stalledBody(200)], 2],
  ])("stops after 10 seconds without %s", async (_, answers, requests) => {
    vi.useFakeTimers();
    const { calls } = orange(...answers);
    const error = failure(provider().checkBalance());
    await vi.advanceTimersByTimeAsync(10_000);
    expect(await error).toMatchObject({ reason: "TIMEOUT", status: undefined });
    expect(calls).toHaveLength(requests);
  });

  it.each([
    ["a refusal that echoes the request", refused(400, { message: "tok-secret client-secret-value developer-id-value" })],
    ["a malformed answer", contracts(contract({ availableUnits: "tok-secret client-secret-value" }))],
  ])("carries nothing sensitive from %s", async (_, answer) => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date(NOW));
    orange(token("tok-secret"), answer);
    const error = await failure(provider().checkBalance());
    const shown = [inspect(error, { depth: null }), error.stack, error.message].join("\n");
    for (const secret of ["tok-secret", "client-secret-value", "developer-id-value"]) {
      expect(shown).not.toContain(secret);
    }
  });
});

it("returns a Balance", () => {
  expectTypeOf(provider().checkBalance).returns.resolves.toEqualTypeOf<Balance>();
});
