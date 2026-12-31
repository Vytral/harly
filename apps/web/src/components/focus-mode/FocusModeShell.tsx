"use client";

/**
 * Full-viewport shell for focus-mode editors (career page builder today, email
 * builder tomorrow). Owns the entire `h-dvh` , a fixed contextual top bar plus
 * a body that fills the remaining height and never scrolls at the shell level
 * (inner columns own their own scroll). Assumes it is mounted under a route
 * layout that has already stripped the app chrome (see app/(fullscreen)).
 */
export function FocusModeShell({
  title,
  topBar,
  children,
}: {
  /** The page's heading, for those who do not see the top bar. */
  title: string;
  topBar: React.ReactNode;
  children: React.ReactNode;
}) {
  return (
    <div className="relative flex h-dvh w-full flex-col overflow-clip bg-paper">
      {topBar}
      <main className="flex min-h-0 flex-1">
        <h1 className="sr-only">{title}</h1>
        {children}
      </main>
    </div>
  );
}
