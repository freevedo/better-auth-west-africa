import { expect, it } from "vitest";
import { parsePhoneNumber } from "./phone-number.js";

it.each(["70123456", "+22670123456", "0022670123456", "70 12 34 56", "+226 70.12-34.56"])(
  "reads %j as one canonical number",
  (input) => expect(parsePhoneNumber(input)).toBe("+22670123456"),
);

it.each([
  "7012345",
  "701234567",
  "22670123456",
  "+22570123456",
  "+33612345678",
  "7012345a",
  "",
  undefined,
  70123456,
])("refuses %j", (input) => expect(parsePhoneNumber(input)).toBeNull());
