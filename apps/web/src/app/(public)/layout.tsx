import { ClientMessages } from "@/i18n/ClientMessages";

export default function PublicLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  return (
    <ClientMessages scope="public">
      <div className="min-h-screen bg-background text-foreground">{children}</div>
    </ClientMessages>
  );
}
