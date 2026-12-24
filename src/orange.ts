import { SmsError, type SmsErrorReason } from "./sms-provider.js";

export { SmsError, type SmsErrorReason };

// Nothing here may depend on Better Auth: apps without it import this file.

const API = "https://api.orange.com";
/** Orange's documented sender address for Burkina Faso. */
const DEFAULT_SENDER_ADDRESS = "tel:+2260000";
const TIMEOUT_MS = 10_000;
const TOKEN_MARGIN_MS = 60_000;
const LOW_SMS = 100;
const EXPIRES_SOON_MS = 3 * 24 * 60 * 60 * 1000;

export type OrangeSmsOptions = {
  clientId: string;
  clientSecret: string;
  /** The sender address in your contract, with or without "tel:". */
  senderAddress?: string;
  /** A Sender Name Orange has approved. Without it, Orange's default is shown. */
  senderName?: string;
};

export type Balance = {
  smsLeft: number;
  /** null when there is no Bundle. */
  expiresAt: Date | null;
  warnings: BalanceWarning[];
};
export type BalanceWarning = "LOW" | "EXPIRES_SOON" | "EXPIRED" | "NO_BUNDLE";

export type OrangeSmsProvider = {
  /**
   * Sends to a number like "+22670123456" and returns Orange's reference for the SMS, when it gives
   * one. Rejects with an SmsError.
   */
  send(to: string, message: string): Promise<{ reference?: string }>;
  /**
   * The Balance for Burkina Faso. It sends no SMS, so it is safe to run again. Rejects with an
   * SmsError.
   */
  checkBalance(): Promise<Balance>;
};

type HttpRequest = { method: "GET" | "POST"; headers?: Record<string, string>; body?: string };

async function call(url: string, init: HttpRequest, signal: AbortSignal) {
  try {
    // Following a 307 or 308 would repeat the POST, and could send the SMS twice.
    return await fetch(url, { ...init, signal, redirect: "manual" });
  } catch {
    // The cause is dropped: it can name the URL or repeat what was sent.
    throw new SmsError(signal.aborted ? "TIMEOUT" : "NETWORK_ERROR");
  }
}

/** Gives every request and body read of one operation the same deadline. */
async function withDeadline<T>(work: (signal: AbortSignal) => Promise<T>) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), TIMEOUT_MS);
  try {
    return await work(controller.signal);
  } finally {
    clearTimeout(timer);
  }
}

async function readJson(response: Response, signal: AbortSignal) {
  const body = await response.json().catch(() => null);
  if (signal.aborted) throw new SmsError("TIMEOUT");
  return body;
}

async function refusal(
  response: Response,
  signal: AbortSignal,
  specificReason: (body: any) => SmsErrorReason | false | undefined,
) {
  const { status } = response;
  const body = await readJson(response, signal);
  const reason =
    // Code 53 is Orange's "Too many requests", which can also come with a 403.
    status === 429 || (status === 403 && body?.code === 53)
      ? "RATE_LIMITED"
      : status >= 500
        ? "PROVIDER_ERROR"
        : specificReason(body) || "REFUSED";
  return new SmsError(reason, status);
}

/** The Balance in Orange's contracts answer, or nothing when the answer is unusable. */
function toBalance(contracts: any): Balance | undefined {
  if (!Array.isArray(contracts) || !contracts.every((c) => typeof c?.country === "string")) return;
  const now = Date.now();
  const ours = contracts
    .filter((contract) => contract.country === "BFA")
    .map(({ availableUnits, expirationDate, status }) => {
      // No conversion of either: Number(null) is 0, and Date.parse(2027) is a date.
      const expiresAt = typeof expirationDate === "string" ? Date.parse(expirationDate) : NaN;
      return { units: availableUnits, expiresAt, expired: status === "EXPIRED" || expiresAt <= now };
    });
  if (!ours.every((c) => Number.isFinite(c.units) && Number.isFinite(c.expiresAt))) return;
  if (!ours.length) return { smsLeft: 0, expiresAt: null, warnings: ["NO_BUNDLE"] };

  const valid = ours.filter((contract) => !contract.expired);
  if (!valid.length) {
    const latest = Math.max(...ours.map((contract) => contract.expiresAt));
    return { smsLeft: 0, expiresAt: new Date(latest), warnings: ["EXPIRED"] };
  }

  const stocked = valid.filter((contract) => contract.units > 0);
  const smsLeft = stocked.reduce((sum, contract) => sum + contract.units, 0);
  // An empty Bundle's date says nothing about the SMS still to send.
  const earliest = Math.min(...(stocked.length ? stocked : valid).map((c) => c.expiresAt));
  const warnings: BalanceWarning[] = [];
  if (smsLeft < LOW_SMS) warnings.push("LOW");
  if (earliest - now <= EXPIRES_SOON_MS) warnings.push("EXPIRES_SOON");
  return { smsLeft, expiresAt: new Date(earliest), warnings };
}

/** Sends SMS through the Orange SMS API. */
export function createOrangeSmsProvider({
  clientId,
  clientSecret,
  senderAddress,
  senderName,
}: OrangeSmsOptions): OrangeSmsProvider {
  // `||` because an empty line in a .env file gives "".
  const address = senderAddress || DEFAULT_SENDER_ADDRESS;
  const from = address.startsWith("tel:") ? address : `tel:${address}`;
  const sendUrl = `${API}/smsmessaging/v1/outbound/${encodeURIComponent(from)}/requests`;
  let token: { value: string; renewAt: number } | undefined;

  async function accessToken(signal: AbortSignal) {
    if (token && Date.now() < token.renewAt) return token.value;
    const response = await call(
      `${API}/oauth/v3/token`,
      {
        method: "POST",
        headers: {
          Authorization: `Basic ${btoa(`${clientId}:${clientSecret}`)}`,
          "Content-Type": "application/x-www-form-urlencoded",
        },
        body: "grant_type=client_credentials",
      },
      signal,
    );
    if (!response.ok) {
      throw await refusal(
        response,
        signal,
        () => [400, 401, 403].includes(response.status) && "CREDENTIALS_REFUSED",
      );
    }
    const body = await readJson(response, signal);
    if (!body?.access_token) throw new SmsError("PROVIDER_ERROR", response.status);
    token = {
      value: body.access_token,
      // Orange sends `expires_in` as a string.
      renewAt: Date.now() + Number(body.expires_in) * 1000 - TOKEN_MARGIN_MS,
    };
    return token.value;
  }

  /** A request with the token. Resolves to a 2xx answer, or rejects with an SmsError. */
  async function authorized(
    url: string,
    init: HttpRequest,
    signal: AbortSignal,
    specificReason?: (status: number, body: any) => SmsErrorReason | false | undefined,
  ) {
    const attempt = async () =>
      call(
        url,
        {
          ...init,
          headers: { Authorization: `Bearer ${await accessToken(signal)}`, ...init.headers },
        },
        signal,
      );

    let response = await attempt();
    // The only repeat: Orange did not accept the request, so no SMS can be sent or charged twice.
    if (response.status === 401) {
      token = undefined;
      response = await attempt();
    }
    if (!response.ok) {
      if (response.status === 401) token = undefined;
      throw await refusal(response, signal, (body) =>
        response.status === 401 ? "CREDENTIALS_REFUSED" : specificReason?.(response.status, body),
      );
    }
    return response;
  }

  return {
    async send(to, message) {
      const body = JSON.stringify({
        outboundSMSMessageRequest: {
          address: `tel:${to}`,
          senderAddress: from,
          senderName: senderName || undefined,
          outboundSMSTextMessage: { message },
        },
      });

      return withDeadline(async (signal) => {
        const response = await authorized(
          sendUrl,
          { method: "POST", headers: { "Content-Type": "application/json" }, body },
          signal,
          // SENDER_NAME_REFUSED is inferred: for an unapproved name, Orange documents only
          // "400 requestError".
          (status, answer) =>
            status === 400 && senderName && answer?.requestError && "SENDER_NAME_REFUSED",
        );
        // Orange accepted the SMS: an unreadable body must not turn this into a failure.
        const answer = await response.json().catch(() => null);
        const reference = answer?.outboundSMSMessageRequest?.resourceURL;
        return typeof reference === "string" ? { reference } : {};
      });
    },
    checkBalance() {
      return withDeadline(async (signal) => {
        const url = `${API}/sms/admin/v1/contracts?country=BFA`;
        const response = await authorized(url, { method: "GET" }, signal);
        const balance = toBalance(await readJson(response, signal));
        if (!balance) throw new SmsError("PROVIDER_ERROR", response.status);
        return balance;
      });
    },
  };
}
