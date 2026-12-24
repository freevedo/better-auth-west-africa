# Extend Better Auth's phone plugin instead of replacing it

Better Auth's phone number plugin already issues Codes and handles expiry, attempt limits and atomic single use. We extend it with SMS delivery, number normalisation, abuse limits and balance warnings, rather than writing our own `sendOtp()` / `verifyOtp()`, so that we own as little security-critical code as possible.

## Consequences

- Codes are stored unhashed in the app's verification storage, because the plugin (checked at 1.7.32) has no option to hash them. Someone who can read that storage can use a Code while it is valid (5 minutes by default).
- Our own `verifyOTP` would not fix this: the plugin still stores the unhashed Code, and skips its attempt limit when a custom verifier is set.
- A plain hash of six digits is easily reversed, so a real fix needs a keyed hash. The right place for it is a contribution to Better Auth.
