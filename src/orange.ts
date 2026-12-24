import { SmsError, type SmsErrorReason } from "./sms-provider.js";

export { SmsError, type SmsErrorReason };

// Nothing here may depend on Better Auth: apps without it import this file.

const API = "https://api.orange.com";
/** Orange's documented sender address for Burkina Faso. */
const DEFAULT_SENDER_ADDRESS = "tel:+2260000";
const TIMEOUT_MS = 10_000;
const TOKEN_MARGIN_MS = 60_000;

export type OrangeSmsOptions = {
  clientId: string;
  clientSecret: string;
  /** The sender address in your contract, with or without "tel:". */
  senderAddress?: string;
  /** A Sender Name Orange has approved. Without it, Orange's default is shown. */
  senderName?: string;
};

export type OrangeSmsProvider = {
  /**
   * Sends to a number like "+22670123456" and returns Orange's reference for the SMS, when it gives
   * one. Rejects with an SmsError.
   */
  send(to: string, message: string): Promise<{ reference?: string }>;
};

async function post(url: string, headers: Record<string, string>, body: string, signal: AbortSignal) {
  try {
    // Following a 307 or 308 would repeat the POST, and could send the SMS twice.
    return await fetch(url, { method: "POST", headers, body, signal, redirect: "manual" });
  } catch {
    // The cause is dropped: it can name the URL or repeat what was sent.
    throw new SmsError(signal.aborted ? "TIMEOUT" : "NETWORK_ERROR");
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
    const response = await post(
      `${API}/oauth/v3/token`,
      {
        Authorization: `Basic ${btoa(`${clientId}:${clientSecret}`)}`,
        "Content-Type": "application/x-www-form-urlencoded",
      },
      "grant_type=client_credentials",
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

  return {
    async send(to, message) {
      const controller = new AbortController();
      // One deadline for every request and body read of this send.
      const timer = setTimeout(() => controller.abort(), TIMEOUT_MS);
      const { signal } = controller;
      const body = JSON.stringify({
        outboundSMSMessageRequest: {
          address: `tel:${to}`,
          senderAddress: from,
          senderName: senderName || undefined,
          outboundSMSTextMessage: { message },
        },
      });
      const request = async () =>
        post(
          sendUrl,
          {
            Authorization: `Bearer ${await accessToken(signal)}`,
            "Content-Type": "application/json",
          },
          body,
          signal,
        );

      try {
        let response = await request();
        // The only repeat: Orange did not accept the SMS, so it cannot be sent or charged twice.
        if (response.status === 401) {
          token = undefined;
          response = await request();
        }
        if (!response.ok) {
          if (response.status === 401) token = undefined;
          // SENDER_NAME_REFUSED is inferred: for an unapproved name, Orange documents only
          // "400 requestError".
          throw await refusal(response, signal, (answer) =>
            response.status === 401
              ? "CREDENTIALS_REFUSED"
              : response.status === 400 &&
                senderName &&
                answer?.requestError &&
                "SENDER_NAME_REFUSED",
          );
        }
        // Orange accepted the SMS: an unreadable body must not turn this into a failure.
        const answer = await response.json().catch(() => null);
        const reference = answer?.outboundSMSMessageRequest?.resourceURL;
        return typeof reference === "string" ? { reference } : {};
      } finally {
        clearTimeout(timer);
      }
    },
  };
}
