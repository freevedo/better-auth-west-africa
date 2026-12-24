"use client";

import { type FormEvent, useEffect, useRef, useState } from "react";
import { authClient } from "../auth-client";

type Screen = {
  step: "loading" | "number" | "code" | "in";
  error?: string;
  /** The error is about what was typed, not about the sending. */
  invalid?: boolean;
  /** Off for the first screen only, so that opening the page does not move the focus. */
  focus?: boolean;
};

const GENERAL_ERROR = "Une erreur est survenue. Vérifiez votre connexion et réessayez.";

/** By the server's `code`: its messages are in English. */
const ERRORS: Record<string, string> = {
  INVALID_PHONE_NUMBER:
    "Ce numéro n’est pas accepté. Saisissez un numéro du Burkina Faso à 8 chiffres, par exemple 70 12 34 56.",
};

export default function Page() {
  const [screen, setScreen] = useState<Screen>({ step: "loading" });
  const [number, setNumber] = useState("");
  const target = useRef<HTMLInputElement>(null);
  // A ref, so that a second press is ignored even before the page has redrawn.
  const busy = useRef(false);
  const [pending, setPending] = useState(false);

  const show = (next: Screen) => setScreen({ focus: true, ...next });

  useEffect(() => setScreen({ step: "number" }), []);

  // Every new screen object moves the focus, so the same error twice is announced twice.
  useEffect(() => {
    if (screen.focus) target.current?.focus();
  }, [screen]);

  async function run(action: () => Promise<void>) {
    if (busy.current) return;
    busy.current = true;
    setPending(true);
    // Removes the old error, so that screen readers announce the next one even if it is the same.
    setScreen(({ step }) => ({ step }));
    try {
      await action();
    } catch {
      setScreen(({ step }) => ({ step, error: GENERAL_ERROR, focus: true }));
    } finally {
      busy.current = false;
      setPending(false);
    }
  }

  function sendCode(event: FormEvent) {
    event.preventDefault();
    void run(async () => {
      const { error } = await authClient.phoneNumber.sendOtp({ phoneNumber: number });
      if (!error) return show({ step: "code" });
      show({
        step: "number",
        error: ERRORS[error.code ?? ""] ?? GENERAL_ERROR,
        invalid: error.code === "INVALID_PHONE_NUMBER",
      });
    });
  }

  const alert = screen.error && (
    <p id="error" role="alert">
      {screen.error}
    </p>
  );
  const describedBy = screen.error ? "hint error" : "hint";

  return (
    <main>
      <h1>Connexion</h1>
      {screen.step === "loading" && <p>Chargement…</p>}

      {screen.step === "number" && (
        <form onSubmit={sendCode} noValidate>
          <label htmlFor="number">Numéro de téléphone</label>
          <p id="hint">Numéro du Burkina Faso, par exemple 70 12 34 56.</p>
          <input
            id="number"
            ref={target}
            type="tel"
            inputMode="tel"
            autoComplete="tel"
            value={number}
            onChange={(event) => setNumber(event.target.value)}
            aria-describedby={describedBy}
            aria-invalid={screen.invalid}
          />
          {alert}
          <button aria-disabled={pending}>Recevoir le code</button>
        </form>
      )}
    </main>
  );
}
