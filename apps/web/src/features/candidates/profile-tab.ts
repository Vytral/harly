/**
 * The profile's tab lives in the URL (`?tab=offers`) so a link, a refresh and
 * the decision bar ("Review offer") can all land on the same tab. Changing it
 * uses the history API only: Next keeps `useSearchParams` in sync without a
 * server round trip.
 */

export const PROFILE_TAB_PARAM = "tab";

/** Anchor of the candidate portal access card on the Activity tab. */
export const PORTAL_ACCESS_ANCHOR = "candidate-portal-access";

export const PROFILE_TABS = [
  "profile",
  "interviews",
  "communication",
  "evaluation",
  "offers",
  "activity",
  "privacy",
] as const;
export type ProfileTab = (typeof PROFILE_TABS)[number];

export function isProfileTab(value: string | null | undefined): value is ProfileTab {
  return typeof value === "string" && (PROFILE_TABS as readonly string[]).includes(value);
}

/** Put `tab` in the URL; the tabs follow it. */
export function writeProfileTab(tab: ProfileTab) {
  const url = new URL(window.location.href);
  url.searchParams.set(PROFILE_TAB_PARAM, tab);
  window.history.replaceState(null, "", `${url.pathname}${url.search}`);
}

/** Switch the profile to `tab` and bring the tab strip into view. */
export function openProfileTab(tab: ProfileTab) {
  writeProfileTab(tab);
  document
    .getElementById("candidate-profile-tabs")
    ?.scrollIntoView({ behavior: "smooth", block: "start" });
}

/**
 * Bring the candidate portal access card into view: it lives on the Activity
 * tab, so switch to it first and scroll once the tab has rendered.
 */
export function openPortalAccess() {
  writeProfileTab("activity");
  window.setTimeout(() => {
    document
      .getElementById(PORTAL_ACCESS_ANCHOR)
      ?.scrollIntoView({ behavior: "smooth", block: "center" });
  }, 150);
}

/** The field a new note is written in: it lives on the Activity tab. */
export const NOTE_FIELD_ID = "candidate-note-field";

/** Switch to the notes and put the cursor in an empty note. Writes nothing. */
export function openNote() {
  writeProfileTab("activity");
  window.setTimeout(() => {
    const field = document.getElementById(NOTE_FIELD_ID);
    field?.scrollIntoView({ behavior: "smooth", block: "center" });
    field?.focus({ preventScroll: true });
  }, 150);
}
