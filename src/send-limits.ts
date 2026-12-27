import type { AuthContext, GenericEndpointContext } from "better-auth";
import { APIError, getIP } from "better-auth/api";
import { makeSignature } from "better-auth/crypto";
import {
  countUse,
  deleteExpiredCounters,
  fullUntil,
  giveBackUse,
  type Use,
} from "./counter.js";

const HOUR_S = 60 * 60;
const HOUR_MS = HOUR_S * 1000;
const DAY_MS = 24 * HOUR_MS;

export const LIMIT_ERROR_CODES = {
  SEND_LIMIT_REACHED: {
    code: "SEND_LIMIT_REACHED",
    message: "Too many codes requested, try again later",
  },
  DAILY_CAP_REACHED: {
    code: "DAILY_CAP_REACHED",
    message: "No more codes can be sent today",
  },
} as const;

/** So many Codes to one phone number in a period of so many seconds. */
type PeriodLimit = { codes: number; seconds: number };

export type SendLimits = {
  /** Seconds one phone number waits between two Codes. Default 30. */
  cooldownSeconds: number;
  /** Codes one phone number may request per hour. Default 5. */
  perNumberPerHour: number;
  /** Codes one IP address may request per hour. Mobile users often share one. Default 20. */
  perIpPerHour: number;
  /** SMS the whole app may send per day, UTC, which is local time in Burkina Faso. Default 200. */
  dailyCap: number;
  /**
   * Limits for one phone number over periods you choose, all enforced together. Replaces the
   * default of 5 per hour; a `perNumberPerHour` you set yourself is enforced as well.
   */
  perNumber?: PeriodLimit[];
  /**
   * Gives a failed send, timeouts included, back to the number, IP address and cooldown limits.
   * The Daily Cap still counts it. Default false, as that SMS may have been charged.
   */
  refundFailedSends?: boolean;
};

const DEFAULTS = {
  cooldownSeconds: 30,
  perNumberPerHour: 5,
  perIpPerHour: 20,
  dailyCap: 200,
};

/** Fills in defaults. Throws on a bad value, so a mistyped setting cannot remove a limit. */
export function resolveLimits(limits: Partial<SendLimits> = {}) {
  const { perNumber, refundFailedSends = false, ...counts } = limits;
  if (typeof refundFailedSends !== "boolean") {
    throw new Error("limits.refundFailedSends must be true or false");
  }
  const resolved = { ...DEFAULTS, ...counts };
  for (const [name, value] of Object.entries(resolved)) assertCount(`limits.${name}`, value);
  const { perNumberPerHour, ...rest } = resolved;
  const others = { ...rest, refundFailedSends };
  const hourly = { codes: perNumberPerHour, seconds: HOUR_S };
  if (perNumber === undefined) return { ...others, perNumber: [hourly] };
  assertPeriodLimits(perNumber);
  const all = "perNumberPerHour" in counts ? [...perNumber, hourly] : perNumber;
  // Loosest first, so that of two limits over one period the stricter one is kept.
  const byPeriod = new Map(
    [...all].sort((a, b) => b.codes - a.codes).map((limit) => [limit.seconds, limit]),
  );
  // Shortest first, so a request refused by a short limit does not use up a longer one.
  return { ...others, perNumber: [...byPeriod.values()].sort((a, b) => a.seconds - b.seconds) };
}

function assertPeriodLimits(perNumber: PeriodLimit[]) {
  if (!Array.isArray(perNumber) || perNumber.length === 0) {
    throw new Error("limits.perNumber must be a list of at least one limit");
  }
  for (const [i, limit] of perNumber.entries()) {
    assertCount(`limits.perNumber[${i}].codes`, limit?.codes);
    assertCount(`limits.perNumber[${i}].seconds`, limit?.seconds);
  }
  if (new Set(perNumber.map((limit) => limit.seconds)).size < perNumber.length) {
    throw new Error("limits.perNumber must not repeat a period");
  }
}

type ResolvedLimits = ReturnType<typeof resolveLimits>;

export function assertCount(name: string, value: unknown) {
  if (!Number.isSafeInteger(value) || (value as number) < 1) {
    throw new Error(`${name} must be a whole number of at least 1`);
  }
}

function refuse(
  status: "TOO_MANY_REQUESTS" | "SERVICE_UNAVAILABLE",
  error: { code: string; message: string },
  until: number,
): never {
  const retryAfterSeconds = Math.max(1, Math.ceil((until - Date.now()) / 1000));
  throw new APIError(status, { ...error, retryAfterSeconds });
}

/** The caller's bucket, or null when there is none to limit. */
function ipBucket(ctx: GenericEndpointContext, auth: AuthContext): string | null {
  const source = ctx.request ?? ctx.headers;
  // Trusted server code calling `auth.api` without headers has no caller to limit.
  if (!source || auth.options.advanced?.ipAddress?.disableIpTracking) return null;
  const ip = getIP(source, auth.options);
  if (ip) return ip;
  // Shared, as in Better Auth's own rate limiter: skipping the limit would let anyone avoid it by
  // sending a forged header.
  auth.logger.warn(
    "No trusted client IP, so all such callers share one SMS limit. Set `advanced.ipAddress` in your Better Auth options.",
  );
  return "unknown";
}

/**
 * Counts one SMS against every limit, or throws. With `refundFailedSends`, returns what gives it
 * back if the send fails. Must run before a Code is issued: issuing replaces the previous Code, so
 * a refusal after that would break the one the user already received.
 */
export async function enforceSendLimits(
  ctx: GenericEndpointContext,
  phoneNumber: string,
  limits: ResolvedLimits,
  onDailyCapReached?: () => void | Promise<void>,
) {
  const auth = ctx.context;
  const { adapter } = auth;
  const now = Date.now();
  const hash = (value: string) => makeSignature(`sms-counter:${value}`, auth.secret);
  const numberHash = await hash(phoneNumber);

  const uses: Use[] = [];
  // `reported` are the limits the caller has to wait out if this one refuses.
  const use = async (key: string, max: number, windowMs: number, reported = [{ key, max }]) => {
    const counted = await countUse(adapter, { key, max, expiresAt: now + windowMs });
    if (counted) return void uses.push(counted);
    const full = await Promise.all(reported.map((l) => fullUntil(adapter, l.key, l.max)));
    const until = Math.max(now, ...full.map((time) => time ?? now));
    refuse("TOO_MANY_REQUESTS", LIMIT_ERROR_CODES.SEND_LIMIT_REACHED, until);
  };

  // Looked at first so that tapping "resend" too early does not use up a shared IP's allowance.
  const cooldownKey = `cooldown:${numberHash}`;
  const coolingUntil = await fullUntil(adapter, cooldownKey, 1);
  if (coolingUntil) {
    refuse("TOO_MANY_REQUESTS", LIMIT_ERROR_CODES.SEND_LIMIT_REACHED, coolingUntil);
  }

  // The IP comes before the number, so a blocked caller cannot use up someone else's number.
  const ip = ipBucket(ctx, auth);
  if (ip) await use(`ip:${await hash(ip)}`, limits.perIpPerHour, HOUR_MS);
  await use(cooldownKey, 1, limits.cooldownSeconds * 1000);
  const periods = limits.perNumber.map(({ codes, seconds }) => ({
    // The hourly key has no suffix, so that upgrading keeps the counts already running.
    key: `number:${numberHash}${seconds === HOUR_S ? "" : `:${seconds}`}`,
    max: codes,
    windowMs: seconds * 1000,
  }));
  for (const { key, max, windowMs } of periods) await use(key, max, windowMs, periods);

  // Last, so only SMS about to be sent count. Never given back: a failed send may have been charged.
  const midnight = (Math.floor(now / DAY_MS) + 1) * DAY_MS;
  const sentToday = await countUse(adapter, {
    key: "daily-cap",
    max: limits.dailyCap,
    expiresAt: midnight,
  });
  if (!sentToday) {
    refuse("SERVICE_UNAVAILABLE", LIMIT_ERROR_CODES.DAILY_CAP_REACHED, midnight);
  }

  // Housekeeping and alerts must not stop this SMS, which is already allowed.
  try {
    if (sentToday.count === 1) await deleteExpiredCounters(adapter);
    if (sentToday.count === limits.dailyCap) {
      auth.logger.error(
        `Daily Cap of ${limits.dailyCap} SMS reached. No Code will be sent until midnight UTC.`,
      );
      await onDailyCapReached?.();
    }
  } catch {
    auth.logger.error("Clearing old SMS counters or onDailyCapReached failed");
  }

  if (!limits.refundFailedSends) return;
  return async () => {
    const results = await Promise.allSettled(uses.map((counted) => giveBackUse(adapter, counted)));
    if (results.some((result) => result.status === "rejected")) {
      auth.logger.error("Giving back a failed send to the Send Limits failed");
    }
  };
}
