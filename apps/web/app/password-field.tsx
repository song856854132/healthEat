"use client";

import { useState } from "react";
import type { ComponentProps } from "react";
import { Field } from "./field";

/**
 * A password `Field` with a Show / Hide button (T48): the password stays hidden unless the visitor
 * asks to see it. A button, not a checkbox, so the field keeps the only "Password" label.
 */
export function PasswordField(props: Omit<ComponentProps<typeof Field>, "type">) {
  const [shown, setShown] = useState(false);
  return (
    <div className="password-field">
      <Field {...props} type={shown ? "text" : "password"} />
      <button
        type="button"
        className="password-toggle"
        aria-pressed={shown}
        aria-controls={`field-${props.name}`}
        onClick={() => setShown((s) => !s)}
      >
        {shown ? "Hide password" : "Show password"}
      </button>
    </div>
  );
}
