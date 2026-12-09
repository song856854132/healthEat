"use client";

import Link from "next/link";
import { LoginInput } from "@healtheat/shared";
import { Field } from "../field";
import { PasswordField } from "../password-field";
import { firstPerField } from "../lib/form";
import { FormAlert, useAuthForm } from "../use-auth-form";
import type { Validate } from "../use-auth-form";

const FIELDS = ["username", "password"] as const;

const validate: Validate = (data) => {
  const parsed = LoginInput.safeParse({
    username: data.get("username"),
    password: data.get("password"),
  });
  if (parsed.success) return { ok: true, body: parsed.data };
  return {
    ok: false,
    errors: {
      fields: firstPerField(
        parsed.error.flatten((i) => {
          if (i.code === "too_big") return i.message;
          return i.path[0] === "password" ? "Enter your password." : "Enter your username.";
        }).fieldErrors,
      ),
    },
  };
};

export default function LoginPage() {
  const { errors, pending, onSubmit } = useAuthForm("/api/auth/login", FIELDS, validate);

  return (
    <main>
      <h1>Log in</h1>
      {/* method="post": a submit before hydration must not put the password in the URL. */}
      <form className="auth-form" method="post" onSubmit={onSubmit} noValidate>
        <FormAlert message={errors.form} />
        <Field
          name="username"
          placeholder="Your username"
          label="Username"
          autoComplete="username"
          autoCapitalize="none"
          spellCheck={false}
          required
          error={errors.fields.username}
        />
        <PasswordField
          name="password"
          label="Password"
          placeholder="Your password"
          autoComplete="current-password"
          required
          error={errors.fields.password}
        />
        <button
          type="submit"
          className="primary"
          disabled={pending}
          aria-busy={pending || undefined}
        >
          {pending ? "Logging in…" : "Log in"}
        </button>
        <p className="form-footer">
          No account yet? <Link href="/register">Register</Link>
        </p>
      </form>
    </main>
  );
}
