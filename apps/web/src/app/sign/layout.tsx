import { ClientMessages } from "@/i18n/ClientMessages";

export default function SignLayout({ children }: { children: React.ReactNode }) {
  return <ClientMessages scope="link">{children}</ClientMessages>;
}
