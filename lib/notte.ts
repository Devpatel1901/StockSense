// Everything Notte: one profile per user, a login session the human drives, agent sessions that reuse it.
// Docs: https://docs.notte.cc/features/sessions/browser-profiles · https://docs.notte.cc/features/sessions/embed-iframe
import { NotteClient } from "notte-sdk";
import { config } from "./config";
import { getOrCreateUser, update } from "./store";

let client: NotteClient | undefined;
export function notte(): NotteClient {
  if (!config.notte.apiKey) throw new Error("Set NOTTE_API_KEY (https://console.notte.cc/apikeys).");
  return (client ??= new NotteClient({ apiKey: config.notte.apiKey }));
}

/** Viewer URL for an <iframe>: no Notte chrome, and the human can take over (works on mobile). */
export function embedUrl(viewerUrl: string): string {
  return `${viewerUrl}${viewerUrl.includes("?") ? "&" : "?"}mode=embed-minimal&interactive=1`;
}

/**
 * The same live view, watch-only: for links sent over chat, so a tap on the phone can't click in the agent's
 * browser mid-run. Anyone holding the link can watch until the session ends, so send it only to owners.
 */
export function watchUrl(viewerUrl: string): string {
  const u = new URL(viewerUrl);
  u.searchParams.delete("interactive");
  if (!u.searchParams.has("mode")) u.searchParams.set("mode", "embed-minimal");
  return u.toString();
}

/** CSS aspect-ratio for the iframe. Must match the session viewport or the stream letterboxes. */
export const viewerAspectRatio = () => `${config.notte.viewport.width} / ${config.notte.viewport.height}`;

/** Profiles whose session config this process has already brought up to date. */
const configured = new Set<string>();

/**
 * Save the viewport (and optional sticky proxy location) on the profile. It applies to every session on it.
 * Re-applied once per process to existing profiles too, so changing NOTTE_VIEWPORT_* reaches profiles made earlier.
 */
async function applySessionConfig(profileId: string) {
  if (configured.has(profileId)) return;
  const proxies = config.notte.proxyCountry
    ? [{ type: "notte" as const, country: config.notte.proxyCountry as never, ...(config.notte.proxyCity ? { city: config.notte.proxyCity } : {}) }]
    : undefined;
  await notte().profiles.sessionConfigSet(profileId, {
    viewport_width: config.notte.viewport.width,
    viewport_height: config.notte.viewport.height,
    ...(proxies ? { proxies } : {}),
  });
  configured.add(profileId);
}

/** One Notte profile per user (or per user and purpose). Profile names are not unique, so we store and reuse the id. */
export async function ensureProfile(userId = "me", key?: string): Promise<string> {
  const user = getOrCreateUser(userId);
  // key: a separate profile for one purpose, e.g. one per store. Default: the user's main profile.
  const existing = key ? user.profiles?.[key] : user.profileId;
  let alive = false;
  if (existing) {
    try {
      await notte().profiles.get(existing);
      alive = true;
    } catch {
      // Deleted on the Notte side: fall through and create a new one.
    }
  }
  if (existing && alive) {
    // Not fatal: sessions also pass the viewport when they start.
    await applySessionConfig(existing).catch((e) => console.warn(`[notte] couldn't update profile config: ${e instanceof Error ? e.message : e}`));
    return existing;
  }
  const profile = await notte().profiles.create({ name: key ? `hackathon-${userId}-${key}` : `hackathon-${userId}` });
  await applySessionConfig(profile.profile_id);
  update((db) => {
    const u = db.users.find((x) => x.id === userId)!;
    if (key) (u.profiles ??= {})[key] = profile.profile_id;
    else u.profileId = profile.profile_id;
  });
  return profile.profile_id;
}

const base = () => ({
  viewport_width: config.notte.viewport.width,
  viewport_height: config.notte.viewport.height,
  solve_captchas: true,
});

/**
 * Login bootstrap: the human signs in through the embedded viewer.
 * persist=true saves cookies + localStorage to the profile when the session stops.
 * Longer idle timeout so people have time to find their password.
 */
export async function startLoginSession(profileId: string, url: string) {
  const s = await notte().sessions.start({
    ...base(),
    profile: { id: profileId, persist: true },
    idle_timeout_minutes: 15,
    max_duration_minutes: 30,
    tags: { purpose: "login" },
  });
  if (url) await notte().sessions.execute(s.session_id, { type: "goto", url });
  return { sessionId: s.session_id, viewerUrl: embedUrl(s.viewer_url ?? "") };
}

/**
 * Agent run on a profile, short timeouts. Read-only (persist=false) by default, so a run never overwrites a
 * login. persist=true saves cookies + localStorage back when the session stops: for stores that keep the cart
 * in the browser, so the next run (the purchase, after the human's "yes") finds the same cart.
 */
export async function startAgentSession(profileId: string, persist = false) {
  const s = await notte().sessions.start({
    ...base(),
    profile: { id: profileId, persist },
    idle_timeout_minutes: 5,
    max_duration_minutes: 20,
    tags: { purpose: "agent" },
  });
  return { sessionId: s.session_id, viewerUrl: embedUrl(s.viewer_url ?? "") };
}

export async function stopSession(sessionId: string) {
  try {
    return await notte().sessions.stop(sessionId);
  } catch (e) {
    // Already closed (timeout, or stopped elsewhere) is fine.
    return { status: "closed", error: String(e) };
  }
}
