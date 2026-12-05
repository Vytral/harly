"use client";

import { useRouter } from "next/navigation";
import { useTranslations } from "next-intl";
import { useTransition } from "react";
import { toast } from "@/lib/notification-island/toast";

import { joinViaInviteLinkAction } from "@/features/workspaces/actions";
import { authClient } from "@/lib/auth-client";
import { authPrimaryButtonClassName } from "@/components/ui/auth-fields";

export function JoinWorkspaceButton({ token }: { token: string }) {
  const t = useTranslations("accessInvitation");
  const router = useRouter();
  const [isPending, startTransition] = useTransition();

  return (
    <button
      type="button"
      disabled={isPending}
      className={authPrimaryButtonClassName}
      onClick={() => {
        startTransition(async () => {
          const result = await joinViaInviteLinkAction(token);

          if (!result.success || !result.organizationId) {
            toast.error(result.error ?? t("joinFailed"));
            return;
          }

          await authClient.organization.setActive({
            organizationId: result.organizationId,
          });

          router.replace("/dashboard");
          router.refresh();
        });
      }}
    >
      {isPending ? t("joining") : t("joinWorkspace")}
    </button>
  );
}
