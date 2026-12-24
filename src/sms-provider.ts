/** A company that delivers SMS. `send` rejects when the SMS was not accepted for delivery. */
export type SmsProvider = {
  send(to: string, message: string): Promise<void>;
};
