/**
 * A company that delivers SMS. `send` rejects when the SMS was not accepted for delivery, and may
 * return something about the accepted SMS, such as the Provider's reference.
 */
export type SmsProvider = {
  send(to: string, message: string): Promise<unknown>;
};

/** Every reason an SmsError can give. A closed list, so a reason is always safe to log. */
export const SMS_ERROR_REASONS = [
  "TIMEOUT",
  "NETWORK_ERROR",
  "CREDENTIALS_REFUSED",
  "RATE_LIMITED",
  "SENDER_NAME_REFUSED",
  "PROVIDER_ERROR",
  "REFUSED",
] as const;

export type SmsErrorReason = (typeof SMS_ERROR_REASONS)[number];

/**
 * A failed request to a Provider, such as a send or a balance check. It carries no cause, URL or
 * Provider text on purpose: any of them can contain the number, the Code or a credential.
 */
export class SmsError extends Error {
  override name = "SmsError";

  constructor(
    readonly reason: SmsErrorReason,
    /** The HTTP status of the Provider's answer, when there was one. */
    readonly status?: number,
  ) {
    super(`SMS provider error: ${reason}${status ? ` (HTTP ${status})` : ""}`);
  }
}
