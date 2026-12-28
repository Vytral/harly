import { ClientMessages } from "@/i18n/ClientMessages";

export default function ScheduleLayout({ children }: { children: React.ReactNode }) {
  return <ClientMessages scope="link">{children}</ClientMessages>;
}
