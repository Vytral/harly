import { ClientMessages } from "@/i18n/ClientMessages";
import { NOINDEX_METADATA } from "@/lib/seo/noindex";

export const dynamic = "force-dynamic";

export const metadata = NOINDEX_METADATA;

export default function PortalLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  return (
    <ClientMessages scope="portal">
      <div className="min-h-screen bg-background">
        {children}
      </div>
    </ClientMessages>
  );
}
