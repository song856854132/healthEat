import { PublicProfileView } from "@healtheat/shared";
import { request } from "./request";
import type { ApiResult } from "./request";

// Public profiles (T47; design doc, Pages table: /profile/[username], "Public profile (sensitive
// hidden)"). The API (T27) strips private fields for everyone but the account itself.

/** The public profile page of an account. */
export function profileHref(username: string): string {
  return `/profile/${encodeURIComponent(username)}`;
}

/** GET /api/users/:username: public fields for anyone; 404 user_not_found for unknown or closed accounts. */
export function getPublicProfile(
  username: string,
  signal?: AbortSignal,
): Promise<ApiResult<PublicProfileView>> {
  return request(
    `/api/users/${encodeURIComponent(username)}`,
    PublicProfileView,
    { signal },
    { user_not_found: "There is no account with that username." },
  );
}
