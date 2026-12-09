"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import { PASSWORD_MIN_LENGTH, RegisterInput } from "@healtheat/shared";
import { Field } from "../field";
import { PasswordField } from "../password-field";
import { FALLBACK_TIME_ZONE, browserTimeZone, firstPerField, knownTimeZones } from "../lib/form";
import { FormAlert, useAuthForm } from "../use-auth-form";
import type { Validate } from "../use-auth-form";

// /register (T23), in the v2 UI design's words (artboard "2. Log in and Register", T41): h1, button
// and footer say "Register", and the time zone is a field the visitor can see and change, filled in
// with the browser's zone. "Today" for logs and Home's meter starts at midnight there.

const FIELDS = ["username", "email", "password", "timezone"] as const;

/** Shown when the zone typed in is not one of the zones on offer. */
const UNKNOWN_ZONE =
  "healthEat does not know this time zone. Use a name from the suggestions, like Europe/London.";
const NO_ZONE = "Enter a time zone.";

/**
 * True when the zone typed in is one the visitor could pick: this browser's own, UTC, or one in its
 * zone list. Intl also takes abbreviations and offsets ("EST", "+05:30") and turns some into another
 * zone ("EST" into America/Panama, with no daylight saving), which would move the member's midnight
 * for half the year without a word, so those are refused here.
 */
function offeredZone(typed: string, canonical: string): boolean {
  if (typed.toLowerCase() !== canonical.toLowerCase()) return false;
  const known = knownTimeZones();
  if (!known.length) return true; // no list to check against: the shared schema's check stands
  const name = canonical.toLowerCase();
  return [browserTimeZone(), FALLBACK_TIME_ZONE, ...known].some((z) => z.toLowerCase() === name);
}

const validate: Validate = (data) => {
  const parsed = RegisterInput.safeParse({
    username: data.get("username"),
    email: data.get("email"),
    password: data.get("password"),
    timezone: String(data.get("timezone") ?? "").trim(),
  });
  if (parsed.success) {
    if (!offeredZone(String(data.get("timezone") ?? "").trim(), parsed.data.timezone))
      return { ok: false, errors: { fields: { timezone: UNKNOWN_ZONE } } };
    return { ok: true, body: parsed.data };
  }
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
    if (!fromApi) return;
    // Only the zone that was sent is replaced: one typed while the request was out stays.
    setZone((z) => (z.trim() === sent ? FALLBACK_TIME_ZONE : z));
    // The field message is not an alert, so focus the field: its new value and the message are read.
    document.getElementById("field-timezone")?.focus();
  }, [fromApi, apiError, sent]);
  // Once the visitor picks another zone, the API's refusal of the old one no longer applies.
  const zoneError = !apiError
    ? undefined
    : !fromApi
      ? apiError
      : zone === FALLBACK_TIME_ZONE && sent !== FALLBACK_TIME_ZONE
        ? `healthEat does not know ${sent}. UTC is filled in instead: press Register to use it, or pick another zone.`
        : zone.trim() === sent
          ? `healthEat does not know ${sent}. Pick another zone from the suggestions.`
          : undefined;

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
          placeholder="e.g. jane_doe"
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
          placeholder="you@example.com"
          label="Email"
          type="email"
          autoComplete="email"
          required
          error={errors.fields.email}
        />
        <PasswordField
          name="password"
          label="Password"
          placeholder={`At least ${PASSWORD_MIN_LENGTH} characters`}
          autoComplete="new-password"
          required
          error={errors.fields.password}
          hint={`At least ${PASSWORD_MIN_LENGTH} characters.`}
        />
        <Field
          name="timezone"
          placeholder="e.g. America/New_York"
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
