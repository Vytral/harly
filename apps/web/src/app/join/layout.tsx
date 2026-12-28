import { ClientMessages } from "@/i18n/ClientMessages";

export default function JoinLayout({ children }: { children: React.ReactNode }) {
  return <ClientMessages scope="entry">{children}</ClientMessages>;
}
