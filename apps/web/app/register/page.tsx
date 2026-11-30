"use client";

import Link from "next/link";
import { useState } from "react";
import { PASSWORD_MIN_LENGTH, RegisterInput } from "@healtheat/shared";
import { Field } from "../field";
import { browserTimeZone, firstPerField, knownTimeZones } from "../lib/form";
import { FormAlert, useAuthForm } from "../use-auth-form";
import type { Validate } from "../use-auth-form";

// /register (T23), in the v2 UI design's words (artboard "2. Log in and Register", T41): h1, button
// and footer say "Register", and the time zone is a field the visitor can see and change, filled in
// with the browser's zone. "Today" for logs and Home's meter starts at midnight there.

const FIELDS = ["username", "email", "password", "timezone"] as const;

/** Shown when a zone is refused, by this browser or by the API (their zone lists can differ). */
const UNKNOWN_ZONE = "healthEat does not know this time zone. Pick one from the suggestions.";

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
      if (i.path[0] === "timezone") return UNKNOWN_ZONE;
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
  // Read once on the client; the page renders in the browser ("use client"), so there is no server
  // value to disagree with.
  const [zones] = useState(knownTimeZones);
  const [zone] = useState(browserTimeZone);
  // The API's wording for a zone its runtime does not know is for developers; say it for people.
  const zoneError = errors.fields.timezone ? UNKNOWN_ZONE : undefined;

  return (
    <main>
      <h1>Register</h1>
      {/* method="post": a submit before hydration must not put the password in the URL. */}
      <form className="auth-form" method="post" onSubmit={onSubmit} noValidate>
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
          defaultValue={zone}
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
