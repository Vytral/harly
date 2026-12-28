import { useTranslations } from "next-intl";

import { cn } from "@/lib/utils";

import type { AccommodationContact } from "./accommodation-contact";
import { AccommodationContactNote } from "./AccommodationContactNote";
import type { ResolvedNotice } from "./config";

/**
 * The workspace's hiring notices (equal opportunity, pay transparency, use of
 * AI) as the recruiter wrote them. Quiet small print: present and readable,
 * never louder than the job itself.
 */
export function HiringNotices({
  notices,
  accommodationContact,
  className,
}: {
  notices: ResolvedNotice[];
  /** Shown under the accommodation notice, where there is one. */
  accommodationContact?: AccommodationContact | null;
  className?: string;
}) {
  const t = useTranslations("features.compliance.notices");
  if (notices.length === 0) return null;
  return (
    <aside
      aria-label={t("label")}
      className={cn("space-y-3 text-[13px] leading-relaxed text-soft-ink", className)}
    >
      {notices.map((notice) => (
        <div key={notice.kind}>
          <p className="font-semibold text-near-ink">{t(`titles.${notice.kind}`)}</p>
          <p className="mt-0.5 whitespace-pre-line">{notice.text}</p>
          {notice.kind === "accommodation" && accommodationContact ? (
            <AccommodationContactNote contact={accommodationContact} className="mt-2" />
          ) : null}
        </div>
      ))}
    </aside>
  );
}
