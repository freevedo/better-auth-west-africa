import { DatabaseSync } from "node:sqlite";
import { betterAuth } from "better-auth";
import { createFakeSmsProvider, westAfricaPhone } from "better-auth-west-africa";

// No `secret` here: Better Auth then uses its public development secret, which it refuses in
// production.
export const auth = betterAuth({
  appName: "Exemple",
  baseURL: { allowedHosts: ["localhost:*"], protocol: "http" },
  database: new DatabaseSync(process.env.DATABASE_PATH ?? "auth.sqlite"),
  session: { expiresIn: 90 * 24 * 60 * 60 },
  // The Code is printed in the terminal. For real SMS, see "Orange Burkina Faso" in ../README.md.
  plugins: [westAfricaPhone({ sms: createFakeSmsProvider({ log: console.info }) })],
});
