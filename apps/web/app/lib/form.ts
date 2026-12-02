import { isValidTimeZone } from "@healtheat/shared";

/**
 * First message per field from zod's `error.flatten(mapper).fieldErrors`. The pages pass a mapper
 * that swaps zod's generic wording for friendlier text where it helps.
 */
export function firstPerField(
  fieldErrors: Partial<Record<string, readonly string[]>>,
): Record<string, string> {
  const fields: Record<string, string> = {};
  for (const [key, messages] of Object.entries(fieldErrors)) {
    if (messages?.[0]) fields[key] = messages[0];
  }
  return fields;
}

/** Filled in when the browser reports no usable zone; the account's time zone can be changed later. */
export const FALLBACK_TIME_ZONE = "UTC";

/**
 * The browser's IANA time zone: Register's time zone field starts with it (design doc, Auth and
 * sessions; T41), and the profile offers it. Falls back to UTC when the browser reports none, or one
 * this runtime cannot compute dates in ("Etc/Unknown").
 */
export function browserTimeZone(): string {
  let tz: string | undefined;
  try {
    tz = Intl.DateTimeFormat().resolvedOptions().timeZone;
  } catch {
    tz = undefined;
  }
  return tz && isValidTimeZone(tz) ? tz : FALLBACK_TIME_ZONE;
}

/** Every IANA zone this browser knows, for the time zone suggestions (empty where unsupported). */
export function knownTimeZones(): string[] {
  try {
    return Intl.supportedValuesOf("timeZone");
  } catch {
    return [];
  }
}
