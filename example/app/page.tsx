"use client";

import { type FormEvent, useEffect, useRef, useState } from "react";
import { authClient } from "../auth-client";

type Screen = {
  step: "loading" | "number" | "code" | "in";
  error?: string;
  /** The error is about what was typed, not about the sending. */
  invalid?: boolean;
  /** Off for the first screen, so that opening the page does not move it, and while a request runs. */
  focus?: boolean;
};

const GENERAL_ERROR = "Une erreur est survenue. Vérifiez votre connexion Internet et réessayez.";

/** By the server's `code`: its messages are in English. */
const ERRORS: Record<string, string> = {
  INVALID_PHONE_NUMBER:
    "Ce numéro n’est pas accepté. Saisissez un numéro du Burkina Faso à 8 chiffres, par exemple 70 12 34 56.",
  INVALID_OTP: "Code incorrect. Vérifiez le SMS et réessayez.",
  OTP_EXPIRED: "Ce code n’est plus valable. Demandez un nouveau code.",
  OTP_NOT_FOUND: "Ce code n’est plus valable. Demandez un nouveau code.",
  TOO_MANY_ATTEMPTS: "Trop d’essais avec ce code. Demandez un nouveau code.",
  SMS_NOT_SENT: "Le SMS n’a pas pu être envoyé. Réessayez dans une minute.",
  DAILY_CAP_REACHED: "Plus aucun code ne peut être envoyé aujourd’hui. Réessayez demain.",
};

/** After these, the last Code sent can no longer sign anyone in. */
const CODE_ENDING_ERRORS = ["OTP_EXPIRED", "OTP_NOT_FOUND", "TOO_MANY_ATTEMPTS"];

function timeLeft(seconds: number) {
  const [value, unit] = seconds < 60 ? [seconds, "second"] : [Math.ceil(seconds / 60), "minute"];
  return new Intl.NumberFormat("fr", { style: "unit", unit, unitDisplay: "long" }).format(value);
}

function message(error: { code?: string; retryAfterSeconds?: number }) {
  if (error.code === "SEND_LIMIT_REACHED" && error.retryAfterSeconds) {
    return `Trop de demandes de code. Réessayez dans ${timeLeft(error.retryAfterSeconds)}.`;
  }
  return ERRORS[error.code ?? ""] ?? GENERAL_ERROR;
}

/** The last 8 digits, so that "+226 70 12 34 56" and "70123456" are one number. */
const sameNumber = (a: string, b: string) =>
  a.replace(/\D/g, "").slice(-8) === b.replace(/\D/g, "").slice(-8);

export default function Page() {
  const [screen, setScreen] = useState<Screen>({ step: "loading" });
  const [number, setNumber] = useState("");
  const [code, setCode] = useState("");
  /** Where the last Code went, for as long as it may still work. */
  const [sentTo, setSentTo] = useState<string | null>(null);
  const [signedInNumber, setSignedInNumber] = useState("");
  // The one element of the current screen that takes the focus.
  const target = useRef<HTMLInputElement & HTMLHeadingElement>(null);
  // A ref, so that a second press is ignored even before the page has redrawn.
  const busy = useRef(false);
  const [pending, setPending] = useState(false);

  const show = (next: Screen) => setScreen({ focus: true, ...next });

  useEffect(() => {
    // In development React runs this twice: only the last answer counts.
    let stale = false;
    authClient
      .getSession()
      .then(({ data }) => {
        if (stale) return;
        setSignedInNumber(data?.user.phoneNumber ?? "");
        setScreen({ step: data ? "in" : "number" });
      })
      .catch(() => !stale && setScreen({ step: "number" }));
    return () => {
      stale = true;
    };
  }, []);

  // Every new screen object moves the focus, so the same error twice is announced twice.
  useEffect(() => {
    if (screen.focus) target.current?.focus();
  }, [screen]);

  async function run(event: FormEvent, action: () => Promise<void>) {
    event.preventDefault();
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

  const sendCode = (event: FormEvent) =>
    run(event, async () => {
      const { error } = await authClient.phoneNumber.sendOtp({ phoneNumber: number });
      if (!error) {
        setSentTo(number);
        setCode("");
        return show({ step: "code" });
      }

      const previous = sentTo !== null && sameNumber(sentTo, number);
      // A request refused by a limit sends nothing, so the Code already received is not replaced.
      const limit = error.code === "SEND_LIMIT_REACHED" || error.code === "DAILY_CAP_REACHED";
      if (previous && limit) {
        const text = `${message(error)} Si votre dernier code est encore valable, vous pouvez le saisir.`;
        return show({ step: "code", error: text });
      }
      // A failed send has already replaced the previous Code.
      if (previous && error.code === "SMS_NOT_SENT") setSentTo(null);
      show({
        step: "number",
        error: message(error),
        invalid: error.code === "INVALID_PHONE_NUMBER",
      });
    });

  const verifyCode = (event: FormEvent) =>
    run(event, async () => {
      const digits = code.replace(/\s/g, "");
      // Checked here because even an empty Code would use one of the three attempts.
      if (!/^\d{6}$/.test(digits)) {
        return show({ step: "code", error: "Saisissez les 6 chiffres du code.", invalid: true });
      }
      const { data, error } = await authClient.phoneNumber.verify({ phoneNumber: sentTo!, code: digits });
      if (error) {
        // A dead Code leaves nothing to type: go where a new one can be asked for.
        const dead = CODE_ENDING_ERRORS.includes(error.code ?? "");
        if (dead) setSentTo(null);
        const step = dead ? "number" : "code";
        return show({ step, error: message(error), invalid: error.code === "INVALID_OTP" });
      }
      setSignedInNumber(data.user.phoneNumber ?? "");
      setSentTo(null);
      show({ step: "in" });
    });

  const signOut = (event: FormEvent) =>
    run(event, async () => {
      const { error } = await authClient.signOut();
      if (error) throw error;
      setNumber("");
      show({ step: "number" });
    });

  const alert = screen.error && (
    <p id="error" role="alert">
      {screen.error}
    </p>
  );
  const describedBy = screen.error ? "hint error" : "hint";

  return (
    <main>
      {screen.step === "in" ? (
        <h1 ref={target} tabIndex={-1}>
          Connexion réussie
        </h1>
      ) : (
        <h1>Connexion</h1>
      )}
      {screen.step === "loading" && <p>Chargement…</p>}

      {screen.step === "number" && (
        <form key="number" onSubmit={sendCode} noValidate>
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

      {screen.step === "code" && (
        <form key="code" onSubmit={verifyCode} noValidate>
          <label htmlFor="code">Code reçu par SMS</label>
          <p id="hint">Code à 6 chiffres envoyé au {sentTo}.</p>
          {/* No maxLength: it would cut a pasted "123 456". */}
          <input
            id="code"
            ref={target}
            inputMode="numeric"
            autoComplete="one-time-code"
            value={code}
            onChange={(event) => setCode(event.target.value)}
            aria-describedby={describedBy}
            aria-invalid={screen.invalid}
          />
          {alert}
          <button aria-disabled={pending}>Se connecter</button>
          <button
            type="button"
            aria-disabled={pending}
            onClick={() => !busy.current && show({ step: "number" })}
          >
            Changer de numéro ou recevoir un nouveau code
          </button>
        </form>
      )}

      {screen.step === "in" && (
        <form onSubmit={signOut}>
          <p>Numéro : {signedInNumber}</p>
          {alert}
          <button aria-disabled={pending}>Se déconnecter</button>
        </form>
      )}
    </main>
  );
}
