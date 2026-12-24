/**
 * Reads a Burkina Faso number: 8 digits, optionally after "+226" or "00226", with spaces, dots or
 * dashes anywhere. Every accepted form returns the same string ("+22670123456"), so one person
 * never becomes two users. Anything else returns null.
 */
export function parsePhoneNumber(input: unknown): string | null {
  if (typeof input !== "string") return null;
  const digits = /^(?:\+226|00226)?(\d{8})$/.exec(input.replace(/[\s.-]/g, ""))?.[1];
  return digits ? `+226${digits}` : null;
}
