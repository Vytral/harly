/**
 * Shared class strings for the shell. Kept in one place so the header, the
 * sub-nav and the page share one container and the round icon buttons
 * (search, settings, help, bell, avatar, AI) stay identical.
 */

/** The page container (DESIGN.md, Layout): max 1600, gutters 16/24/32/40. */
export const pageContainer =
  "mx-auto w-full max-w-[var(--page-max)] px-4 md:px-6 xl:px-8 min-[1600px]:px-10";

/** Round header button: solid white at rest, so it never reads as disabled. */
export const headerRoundButton =
  "relative inline-flex size-9 shrink-0 items-center justify-center rounded-full bg-pure-snow text-near-ink shadow-[var(--shadow-card)] transition-colors duration-150 ease-out hover:bg-row-wash focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-near-ink data-[state=open]:bg-row-wash";
