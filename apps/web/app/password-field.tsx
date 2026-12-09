"use client";

import { useEffect, useRef, useState } from "react";
import type { ComponentProps } from "react";
import { flushSync } from "react-dom";
import { Field, fieldId } from "./field";

/**
 * A password `Field` with a Show / Hide password button (T48): the password stays hidden unless the
 * visitor asks to see it. The button's words carry the state (no aria-pressed besides), and it is a
 * button, not a checkbox, so the field keeps the only "Password" label. Shown or not, the field never
 * gets text-field help (capitalising, autocorrect, cloud spellcheck), and it is hidden again before
 * its form is sent, so no browser keeps the value from a text field.
 */
export function PasswordField(props: Omit<ComponentProps<typeof Field>, "type">) {
  const [shown, setShown] = useState(false);
  const toggle = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    const form = toggle.current?.form;
    if (!form) return;
    const hide = () => flushSync(() => setShown(false));
    form.addEventListener("submit", hide, true);
    return () => form.removeEventListener("submit", hide, true);
  }, []);
  return (
    <div className="password-field">
      <Field
        autoCapitalize="none"
        autoCorrect="off"
        spellCheck={false}
        {...props}
        type={shown ? "text" : "password"}
      />
      <button
        ref={toggle}
        type="button"
        className="password-toggle"
        aria-controls={fieldId(props.name)}
        onClick={() => setShown((s) => !s)}
      >
        {shown ? "Hide password" : "Show password"}
      </button>
    </div>
  );
}
