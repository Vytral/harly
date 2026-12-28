import { ClientMessages } from "@/i18n/ClientMessages";

export default function AdminLayout({ children }: { children: React.ReactNode }) {
  return <ClientMessages scope="entry">{children}</ClientMessages>;
}
