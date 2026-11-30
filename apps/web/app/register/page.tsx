"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import { PASSWORD_MIN_LENGTH, RegisterInput } from "@healtheat/shared";
import { Field } from "../field";
import { FALLBACK_TIME_ZONE, browserTimeZone, firstPerField, knownTimeZones } from "../lib/form";
import { FormAlert, useAuthForm } from "../use-auth-form";
import type { Validate } from "../use-auth-form";

// /register (T23), in the v2 UI design's words (artboard "2. Log in and Register", T41): h1, button
// and footer say "Register", and the time zone is a field the visitor can see and change, filled in
// with the browser's zone. "Today" for logs and Home's meter starts at midnight there.

const FIELDS = ["username", "email", "password", "timezone"] as const;

/** Shown when this browser does not know the zone typed in. */
const UNKNOWN_ZONE = "healthEat does not know this time zone. Pick one from the suggestions.";
const NO_ZONE = "Enter a time zone.";

const validate: Validate = (data) => {
  const parsed = RegisterInput.safeParse({
    username: data.get("username"),
    email: data.get("email"),
    password: data.get("password"),
    timezone: String(data.get("timezone") ?? "").trim(),
  });
  if (parsed.success) return { ok: true, body: parsed.data };
  const fields = firstPerField(
    parsed.error.flatten((i) => {
      if (i.path[0] === "timezone") return i.code === "too_small" ? NO_ZONE : UNKNOWN_ZONE;
      if (i.path[0] === "email") return "Enter a valid email address.";
      if (i.path[0] === "password")
        return i.code === "too_big"
          ? "That password is too long."
          : `Use at least ${PASSWORD_MIN_LENGTH} characters.`;
      return i.message; // the username rule is already worded for people
    }).fieldErrors,
  );
  return { ok: false, errors: { fields } };
};

export default function RegisterPage() {
  const { errors, pending, onSubmit } = useAuthForm("/api/auth/register", FIELDS, validate);
  // The browser's zone and zone list are read after mounting: the page is also rendered on the
  // server, whose zone (UTC on Vercel) and ICU list differ, and the first client render must match it.
  const [zones, setZones] = useState<string[]>([]);
  const [zone, setZone] = useState("");
  // The zone the last submit sent, to name it if the API refuses it.
  const [sent, setSent] = useState("");
  useEffect(() => {
    const here = browserTimeZone();
    // Intl's list leaves out "UTC" and legacy aliases a browser may report, so add the prefill and
    // the fallback, or a prefilled "UTC" would match no suggestion at all.
    const known = knownTimeZones();
    setZones([...new Set([here, FALLBACK_TIME_ZONE, ...known])]);
    setZone((z) => z || here);
  }, []);

  // A zone this browser knows but the API's runtime does not: the suggestions would offer it again,
  // so fill in UTC, which the API always accepts, and say so. Client messages are the page's own.
  const apiError = errors.fields.timezone;
  const fromApi = apiError !== undefined && apiError !== UNKNOWN_ZONE && apiError !== NO_ZONE;
  useEffect(() => {
    if (fromApi) setZone(FALLBACK_TIME_ZONE);
  }, [fromApi, apiError]);
  const zoneError = !apiError
    ? undefined
    : !fromApi
      ? apiError
      : sent && sent !== FALLBACK_TIME_ZONE
        ? `healthEat does not know ${sent}. UTC is filled in instead: press Register to use it, and change it on your profile later.`
        : UNKNOWN_ZONE;

  return (
    <main>
      <h1>Register</h1>
      {/* method="post": a submit before hydration must not put the password in the URL. */}
      <form
        className="auth-form"
        method="post"
        onSubmit={(e) => {
          setSent(zone.trim());
          void onSubmit(e);
        }}
        noValidate
      >
        <FormAlert message={errors.form} />
        <Field
          name="username"
          label="Username"
          autoComplete="username"
          autoCapitalize="none"
          spellCheck={false}
          required
          error={errors.fields.username}
          hint="3 to 24 characters: lowercase letters, digits and underscore. It cannot be changed later."
        />
        <Field
          name="email"
          label="Email"
          type="email"
          autoComplete="email"
          required
          error={errors.fields.email}
        />
        <Field
          name="password"
          label="Password"
          type="password"
          autoComplete="new-password"
          required
          error={errors.fields.password}
          hint={`At least ${PASSWORD_MIN_LENGTH} characters.`}
        />
        <Field
          name="timezone"
          label="Time zone"
          list={zones.length ? "timezone-options" : undefined}
          value={zone}
          onChange={(e) => setZone(e.target.value)}
          autoComplete="off"
          autoCapitalize="none"
          spellCheck={false}
          required
          error={zoneError}
          hint="Your day starts at midnight here."
        />
        {zones.length ? (
          <datalist id="timezone-options">
            {zones.map((z) => (
              <option key={z} value={z} />
            ))}
          </datalist>
        ) : null}
        <button
          type="submit"
          className="primary"
          disabled={pending}
          aria-busy={pending || undefined}
        >
          {pending ? "Registering…" : "Register"}
        </button>
        <p className="form-footer">
          Already registered? <Link href="/login">Log in</Link>
        </p>
      </form>
    </main>
  );
}
