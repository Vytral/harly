import { useTranslations } from "next-intl";
import {
  LogOutIcon,
} from "lucide-react";
import { signOutPortalAction } from "@/features/portal/actions";

export function PortalSignOutButton() {
  const t = useTranslations("portal");
  return (
    <form action={signOutPortalAction} className="w-full">
      <button
        type="submit"
        className="flex w-full items-center gap-2 px-2 py-1.5 text-sm text-danger-rust transition-colors"
      >
        <LogOutIcon className="size-4" />
        {t("signOut")}
      </button>
    </form>
  );
}
