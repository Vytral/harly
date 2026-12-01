export default function AuthLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  // The canvas lives in AuthShell so screens outside this group match.
  return children;
}
