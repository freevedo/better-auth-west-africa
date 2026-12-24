import { expect, it, vi } from "vitest";
import { setup } from "./test-setup.js";

// Better Auth reads these once, at import. Outside production it treats a missing IP as localhost.
vi.hoisted(() => {
  process.env.NODE_ENV = "production";
  process.env.TEST = "";
});

it("makes callers without a trusted IP share one limit", async () => {
  const sms = { send: vi.fn(async () => {}) };
  const { logs, send } = await setup({ sms, limits: { perIpPerHour: 2 } });

  // A caller adds an address and the proxy appends the real one: Better Auth trusts neither.
  expect((await send("70000001", "41.0.0.1, 41.9.9.9")).status).toBe(200);
  expect((await send("70000002", "41.0.0.2, 41.9.9.9")).status).toBe(200);
  const refused = await send("70000003", "41.0.0.3, 41.9.9.9");

  expect(refused.status).toBe(429);
  expect(refused.body.code).toBe("SEND_LIMIT_REACHED");
  expect(sms.send).toHaveBeenCalledTimes(2);
  expect(JSON.stringify(logs)).toContain("No trusted client IP");
});
