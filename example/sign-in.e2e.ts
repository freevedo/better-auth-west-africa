import { randomInt } from "node:crypto";
import { readFileSync } from "node:fs";
import { expect, test } from "@playwright/test";

test("a person signs in with a phone number through the page", async ({ page, request, context }) => {
  const digits = randomNumber();

  // No form before the page is interactive: an early submit would reload it and lose the number.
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
  await expect(code).toHaveAccessibleDescription(/dernier code est encore valable/);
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
  const submit = page.getByRole("button", { name: "Se connecter" });
  for (let attempt = 1; attempt <= 3; attempt++) {
    // A press removes the last error at once, so these cannot pass on the previous attempt.
    await code.press("Enter");
    await expect(page.locator("#error")).toHaveText(/Code incorrect/);
    await expect(submit).toHaveAttribute("aria-disabled", "false");
  }
  await code.press("Enter");
  await expect(number).toHaveAccessibleDescription(/Trop d’essais/);
  await expect(number).toBeFocused();
});

/** Random, because the two tests share one server and its Send Limits. */
function randomNumber() {
  return `7${String(randomInt(10_000_000)).padStart(7, "0")}`;
}

const wrong = (code: string) => String((Number(code) + 1) % 1_000_000).padStart(6, "0");

/** The fake Provider prints every SMS in the app's output. */
async function readCode(digits: string) {
  const line = new RegExp(`\\+226${digits}: .*code est (\\d{6})`);
  const find = () => line.exec(readFileSync(".e2e/server.log", "utf8"))?.[1];
  await expect.poll(find).toBeDefined();
  return find()!;
}
