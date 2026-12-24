import { randomInt } from "node:crypto";
import { readFileSync } from "node:fs";
import { expect, type Page, test } from "@playwright/test";

test("a person signs in with a phone number through the page", async ({ page, request, context }) => {
  const digits = randomNumber();

  // No form before the page is interactive: an early submit would put the number in the URL.
  expect(await (await request.get("/")).text()).not.toContain("<form");

  await page.goto("/");
  const number = page.getByLabel("Numéro de téléphone");
  await number.fill("12 34");
  await number.press("Enter");
  await expect(page.getByRole("alert").filter({ hasText: "pas accepté" })).toBeVisible();
  await expect(number).toHaveAccessibleDescription(/pas accepté/);
  await expect(number).toHaveAttribute("aria-invalid", "true");
  await expect(number).toBeFocused();

  await number.fill(digits);
  await number.press("Enter");
  const code = page.getByLabel("Code reçu par SMS");
  await expect(code).toBeFocused();
  await expect(code).toHaveAccessibleDescription(new RegExp(`envoyé au ${digits}`));
  await expect(code).toHaveAttribute("autocomplete", "one-time-code");
  await expect(code).toHaveAttribute("inputmode", "numeric");
  const sentCode = await readCode(digits);

  // Refused before sending, so it does not use one of the three attempts.
  await code.press("Enter");
  await expect(page.getByRole("alert").filter({ hasText: "6 chiffres" })).toBeVisible();

  await code.fill(wrong(sentCode));
  await code.press("Enter");
  await expect(code).toHaveAccessibleDescription(/Code incorrect/);
  await expect(code).toHaveAttribute("aria-invalid", "true");
  await expect(code).toBeFocused();

  // Asking again at once meets the Send Limit. The first Code still works, so the page stays here.
  await page.getByRole("button", { name: /Changer de numéro/ }).click();
  await expect(number).toBeFocused();
  await page.getByRole("button", { name: "Recevoir le code" }).click();
  await expect(code).toHaveAccessibleDescription(/dans \d+\ssecondes?\./);
  await expect(code).toHaveAccessibleDescription(/dernier code reçu/);
  await expect(code).toBeFocused();

  // Spaces are allowed, as a pasted Code may have some.
  await code.fill(`${sentCode.slice(0, 3)} ${sentCode.slice(3)}`);
  await code.press("Enter");
  const heading = page.getByRole("heading", { name: "Connexion réussie" });
  await expect(heading).toBeFocused();
  await expect(page.getByText(`+226${digits}`)).toBeVisible();

  const cookie = (await context.cookies()).find((c) => c.name === "better-auth.session_token");
  const days = (cookie!.expires - Date.now() / 1000) / 86_400;
  expect(days).toBeGreaterThan(89.9);
  expect(days).toBeLessThanOrEqual(90);

  await page.reload();
  await expect(heading).toBeVisible();

  await page.getByRole("button", { name: "Se déconnecter" }).click();
  await expect(number).toBeFocused();
  await page.reload();
  await expect(number).toBeVisible();
});

test("after too many wrong Codes, the page asks for a new one", async ({ page }) => {
  const digits = randomNumber();
  await page.goto("/");
  const number = page.getByLabel("Numéro de téléphone");
  await number.fill(digits);
  await number.press("Enter");
  const code = page.getByLabel("Code reçu par SMS");
  await code.fill(wrong(await readCode(digits)));
  for (let attempt = 1; attempt <= 3; attempt++) {
    await answered(page, "verify", () => code.press("Enter"));
  }
  await code.press("Enter");
  await expect(number).toHaveAccessibleDescription(/Trop d’essais/);
  await expect(number).toBeFocused();
});

test("a late session answer does not reset the screen", async ({ page }) => {
  // In development React asks twice: hold back the first, outdated, answer.
  let calls = 0;
  let release = () => {};
  const held = new Promise<void>((resolve) => (release = resolve));
  await page.route("**/get-session", async (route) => {
    if (++calls === 1) await held;
    await route.continue();
  });

  await page.goto("/");
  const number = page.getByLabel("Numéro de téléphone");
  await number.fill("12 34");
  await number.press("Enter");
  await expect(number).toHaveAccessibleDescription(/pas accepté/);

  await answered(page, "get-session", async () => release());
  // Leaves the page the time to react to the answer.
  await page.waitForTimeout(200);
  await expect(number).toHaveAccessibleDescription(/pas accepté/);
});

/** Random, so that a run never meets the Send Limits of another. */
function randomNumber() {
  return `7${String(randomInt(10_000_000)).padStart(7, "0")}`;
}

const wrong = (code: string) => String((Number(code) + 1) % 1_000_000).padStart(6, "0");

/** Waits for the answer, so that the next press is not ignored as a double one. */
async function answered(page: Page, path: string, action: () => Promise<void>) {
  const done = page.waitForEvent("requestfinished", (request) => request.url().includes(path));
  await action();
  await done;
}

/** The fake Provider prints every SMS in the app's output. */
async function readCode(digits: string) {
  const line = new RegExp(`\\+226${digits}: .*code est (\\d{6})`);
  const find = () => line.exec(readFileSync(".e2e/server.log", "utf8"))?.[1];
  await expect.poll(find).toBeDefined();
  return find()!;
}
