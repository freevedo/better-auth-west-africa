import type { BetterAuthPlugin } from "better-auth";
import { APIError, createAuthMiddleware } from "better-auth/api";
import { phoneNumber } from "better-auth/plugins/phone-number";
import { counterSchema } from "./counter.js";
import { parsePhoneNumber } from "./phone-number.js";
import {
  assertCount,
  enforceSendLimits,
  LIMIT_ERROR_CODES,
  resolveLimits,
  type SendLimits,
} from "./send-limits.js";
import { SMS_ERROR_REASONS, SmsError, type SmsProvider } from "./sms-provider.js";

// A safety net for Providers without their own limit. Longer than Orange's 10 s, so that the
// Provider's own outcome wins.
const SEND_TIMEOUT_MS = 11_000;

const SEND_PATH = "/phone-number/send-otp";

const ERROR_CODES = {
  ...LIMIT_ERROR_CODES,
  SMS_NOT_SENT: { code: "SMS_NOT_SENT", message: "SMS not sent, try again" },
} as const;

export type WestAfricaPhoneOptions = {
  sms: SmsProvider;
  /** The SMS text. French by default, starting with Better Auth's `appName`. */
  message?: (data: { appName: string; code: string }) => string;
  limits?: Partial<SendLimits>;
  /** Wrong guesses one Code allows; after the last, even the right Code is refused. Default 3. */
  allowedAttempts?: number;
  /** Called once when the day's last SMS is used, so you can alert someone. */
  onDailyCapReached?: () => void | Promise<void>;
};

const frenchMessage = ({ appName, code }: { appName: string; code: string }) =>
  `${appName} : votre code est ${code}. Ne le partagez avec personne.`;

type StockPlugin = ReturnType<typeof phoneNumber>;

/** Written out because the inferred type cannot be emitted without naming zod internals. */
type WestAfricaPhonePlugin = Omit<StockPlugin, "endpoints" | "hooks" | "schema" | "$ERROR_CODES"> & {
  endpoints: Pick<StockPlugin["endpoints"], "sendPhoneNumberOTP" | "verifyPhoneNumber">;
  hooks: Pick<NonNullable<BetterAuthPlugin["hooks"]>, "before">;
  schema: StockPlugin["schema"] & typeof counterSchema;
  $ERROR_CODES: StockPlugin["$ERROR_CODES"] & typeof ERROR_CODES;
};

/** What the send hook leaves for `sendOTP` on the request's context. */
type SendContext = { giveBackSend?: () => Promise<void> };

/** Rejects after the timeout. The SMS may still arrive, so never resend automatically. */
async function sendWithTimeout(sms: SmsProvider, to: string, message: string) {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new SmsError("TIMEOUT")), SEND_TIMEOUT_MS);
  });
  try {
    await Promise.race([sms.send(to, message), timeout]);
  } finally {
    clearTimeout(timer);
  }
}

/** Better Auth's phone number plugin, limited to Codes by SMS and to Supported Countries. */
export function westAfricaPhone({
  sms,
  message = frenchMessage,
  limits: customLimits,
  onDailyCapReached,
  allowedAttempts,
}: WestAfricaPhoneOptions): WestAfricaPhonePlugin {
  const limits = resolveLimits(customLimits);
  if (allowedAttempts !== undefined) assertCount("allowedAttempts", allowedAttempts);
  const base = phoneNumber({
    allowedAttempts,
    phoneNumberValidator: (value) => parsePhoneNumber(value) === value,
    signUpOnVerification: {
      getTempEmail: () => `${crypto.randomUUID()}@phone.invalid`,
      getTempName: () => "",
    },
    // With `advanced.backgroundTasks` set, users are told the Code was sent: the log is the only trace.
    async sendOTP({ phoneNumber: to, code }, ctx) {
      const appName = ctx?.context.appName ?? "Better Auth";
      try {
        await sendWithTimeout(sms, to, message({ appName, code }));
      } catch (error) {
        // Only a listed reason is logged: a Provider's error can contain the number or the Code.
        const reason =
          error instanceof SmsError && SMS_ERROR_REASONS.includes(error.reason)
            ? `: ${error.reason}`
            : "";
        ctx?.context.logger.error(`The SMS provider failed to send a Code${reason}`);
        await (ctx?.context as SendContext | undefined)?.giveBackSend?.();
        throw APIError.from("BAD_GATEWAY", ERROR_CODES.SMS_NOT_SENT);
      }
    },
  });

  return {
    ...base,
    // Password endpoints are left out: they are more ways to trigger paid SMS.
    endpoints: {
      sendPhoneNumberOTP: base.endpoints.sendPhoneNumberOTP,
      verifyPhoneNumber: base.endpoints.verifyPhoneNumber,
    },
    hooks: {
      before: [
        ...base.hooks.before,
        {
          matcher: (ctx) => ctx.path === SEND_PATH || ctx.path === "/phone-number/verify",
          handler: createAuthMiddleware(async (ctx) => {
            const parsed = parsePhoneNumber(ctx.body?.phoneNumber);
            if (!parsed) {
              throw APIError.from("BAD_REQUEST", base.$ERROR_CODES.INVALID_PHONE_NUMBER);
            }
            const giveBackSend =
              ctx.path === SEND_PATH
                ? await enforceSendLimits(ctx, parsed, limits, onDailyCapReached)
                : undefined;
            // `context` is this request's own, so sendOTP gets back exactly what it was charged.
            return {
              context: {
                body: { ...ctx.body, phoneNumber: parsed },
                context: { giveBackSend } satisfies SendContext,
              },
            };
          }),
        },
      ],
    },
    schema: { ...base.schema, ...counterSchema },
    $ERROR_CODES: { ...base.$ERROR_CODES, ...ERROR_CODES },
  };
}
