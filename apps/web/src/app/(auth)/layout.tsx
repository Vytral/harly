import { Suspense } from "react";

export default function AuthLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  // The canvas lives in AuthShell so screens outside this group match.
  // Password managers (Keeper, LastPass…) inject nodes into these forms before
  // React hydrates. The boundary keeps React's recovery to this subtree instead
  // of re-rendering the whole document, root <head> scripts included.
  return <Suspense>{children}</Suspense>;
}
