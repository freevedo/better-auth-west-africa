import type { BetterAuthClientPlugin } from "better-auth/client";
import { phoneNumberClient } from "better-auth/client/plugins";
import type { westAfricaPhone } from "./west-africa-phone.js";

/** Better Auth's phone number client, typed with only the endpoints `westAfricaPhone` has. */
export function westAfricaPhoneClient() {
  return {
    ...phoneNumberClient(),
    $InferServerPlugin: {} as ReturnType<typeof westAfricaPhone>,
  } satisfies BetterAuthClientPlugin;
}
