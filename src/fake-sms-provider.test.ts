import { afterEach, expect, it, vi } from "vitest";
import { createFakeSmsProvider } from "./fake-sms-provider.js";

afterEach(() => vi.unstubAllEnvs());

it("records SMS and logs them only when asked", async () => {
  const log = vi.fn();
  const sms = createFakeSmsProvider({ log });
  await sms.send("+22670123456", "Bonjour");
  expect(sms.sent).toEqual([{ to: "+22670123456", message: "Bonjour" }]);
  expect(log).toHaveBeenCalledOnce();
});

it("refuses to send in production", async () => {
  vi.stubEnv("NODE_ENV", "production");
  const sms = createFakeSmsProvider();
  await expect(sms.send("+22670123456", "Bonjour")).rejects.toThrow("production");
  expect(sms.sent).toEqual([]);
});
