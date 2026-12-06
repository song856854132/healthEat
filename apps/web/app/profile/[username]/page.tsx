import type { Metadata } from "next";
import { notFound, redirect } from "next/navigation";
import { APP_NAME, USERNAME_PATTERN } from "@healtheat/shared";
import { PublicProfileView } from "./public-profile-view";

type Props = { params: Promise<{ username: string }> };

/** Usernames are stored lowercase; anything that cannot be one (a malformed escape too) is a 404. */
async function usernameFrom(params: Props["params"]): Promise<string | null> {
  const raw = (await params).username;
  let name: string;
  try {
    name = decodeURIComponent(raw).toLowerCase();
  } catch {
    return null;
  }
  return USERNAME_PATTERN.test(name) ? name : null;
}

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  return { title: `${(await usernameFrom(params)) ?? "Profile"} · ${APP_NAME}` };
}

/**
 * /profile/[username] (T47; design doc, Pages table: public profile, sensitive fields hidden). Anyone can
 * open it, anonymous visitors included; the account's own editable profile stays at /profile.
 */
export default async function PublicProfilePage({ params }: Props) {
  const username = await usernameFrom(params);
  if (!username) notFound();
  // One address per profile: another spelling that cleans up to a valid name (/profile/Dana_RD, a
  // double-encoded letter) goes to it. A stored name matches USERNAME_PATTERN, so it needs no escaping.
  if ((await params).username !== username) redirect(`/profile/${username}`);
  return <PublicProfileView key={username} username={username} />;
}
