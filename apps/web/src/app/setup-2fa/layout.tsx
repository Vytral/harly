import { ClientMessages } from "@/i18n/ClientMessages";

export default function Setup2faLayout({ children }: { children: React.ReactNode }) {
  return <ClientMessages scope="entry">{children}</ClientMessages>;
}
