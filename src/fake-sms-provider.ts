import type { SmsProvider } from "./sms-provider.js";

export type SentSms = { to: string; message: string };

/**
 * Keeps SMS in memory instead of sending them, for tests and local development. Pass
 * `log: console.info` to read Codes in the terminal. Refuses to work in production.
 */
export function createFakeSmsProvider(options: { log?: (line: string) => void } = {}) {
  const sent: SentSms[] = [];
  return {
    async send(to, message) {
      if (process.env.NODE_ENV === "production") {
        throw new Error("The fake SMS provider cannot be used in production.");
      }
      sent.push({ to, message });
      options.log?.(`[fake SMS] ${to}: ${message}`);
    },
    /** Every SMS so far, oldest first. */
    sent: sent as readonly SentSms[],
  } satisfies SmsProvider & { sent: readonly SentSms[] };
}
