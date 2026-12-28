import type { ReactNode } from "react";

import { cn } from "@/lib/utils";

/**
 * A configuration form laid out on a page of its own. A bounded task beside the
 * current screen is a `SidePanel`.
 */
export function DrawerLayout({
  title,
  description,
  footer,
  children,
  className,
}: {
  title: ReactNode;
  description?: ReactNode;
  footer?: ReactNode;
  children: ReactNode;
  className?: string;
}) {
  return (
    <section className={cn("mx-auto w-full max-w-4xl space-y-6", className)}>
      <header className="border-b pb-5">
        <h2 className="text-xl font-semibold text-foreground">{title}</h2>
        {description ? (
          <p className="mt-1.5 max-w-2xl text-sm text-muted-foreground">{description}</p>
        ) : null}
      </header>
      <div className="max-w-3xl">{children}</div>
      {footer ? (
        <footer className="sticky bottom-[var(--tabbar-offset)] -mx-4 flex justify-end gap-2 border-t bg-background/95 px-4 py-4 backdrop-blur sm:-mx-6 sm:px-6">
          {footer}
        </footer>
      ) : null}
    </section>
  );
}
