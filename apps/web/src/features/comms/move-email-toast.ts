import { toast } from "sonner";

import { cancelMoveCandidateEmails } from "@/features/pipeline/actions";

import type { MoveNoticeToast } from "./move-report";

/** Long enough to read and reach the button; the email waits for minutes. */
const DURATION_MS = 15_000;
// A long sentence wraps, which a pill shape would clip; the button is 44 px on a phone.
const CLASSES = { toast: "!rounded-2xl", actionButton: "!h-11 !px-3 sm:!h-7" };

/**
 * Shows a move notice. "Don't send" asks the server and reports what it really
 * stopped: a worker may already have an email.
 */
export function showMoveNotice(notice: MoveNoticeToast) {
  const { action } = notice;
  toast.message(notice.message, {
    duration: DURATION_MS,
    classNames: CLASSES,
    ...(action
      ? {
          action: {
            label: action.label,
            onClick: () => {
              if (action.kind === "link") {
                window.location.assign(action.href);
                return;
              }
              void cancelMoveCandidateEmails({
                workspaceId: action.workspaceId,
                eventIds: action.eventIds,
              })
                .then((response) => {
                  if (!response.success) toast.error(response.error ?? action.failedMessage);
                  else if (response.tooLate) {
                    toast.warning(action.tooLate(response.cancelled ?? 0, response.tooLate));
                  } else toast.success(action.stopped(response.cancelled ?? 0));
                })
                .catch(() => toast.error(action.failedMessage));
            },
          },
        }
      : {}),
  });
}
