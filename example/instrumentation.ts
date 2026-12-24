// Next runs this once at startup, so the tables exist before the first request.
export async function register() {
  // Imported here because `node:sqlite` does not exist in Next's edge runtime.
  if (process.env.NEXT_RUNTIME !== "nodejs") return;
  const { auth } = await import("./auth");
  const { getMigrations } = await import("better-auth/db/migration");
  await (await getMigrations(auth.options)).runMigrations();
}
