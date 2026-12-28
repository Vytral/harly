import { useTranslations } from "next-intl";

import { cn } from "@/lib/utils";

import { accommodationHref, type AccommodationContact } from "./accommodation-contact";

/** "Need an adjustment?": the workspace's contact, to reach outside Harly. */
export function AccommodationContactNote({
  contact,
  className,
}: {
  contact: AccommodationContact;
  className?: string;
}) {
  const t = useTranslations("features.compliance.accommodation");
  const href = contact.channel && contact.value ? accommodationHref(contact.channel, contact.value) : null;
  return (
    <div className={cn("text-[13px] leading-relaxed text-soft-ink", className)}>
      <p className="font-semibold text-near-ink">{t("heading")}</p>
      {contact.text ? <p className="mt-0.5 whitespace-pre-line break-words">{contact.text}</p> : null}
      {href ? (
        <p className="mt-1">
          <a
            href={href}
            className="inline-block break-all rounded-sm py-1 font-medium text-near-ink underline underline-offset-2 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-near-ink"
            {...(contact.channel === "url"
              ? { target: "_blank", rel: "noopener noreferrer", referrerPolicy: "no-referrer" as const }
              : {})}
          >
            {contact.value}
            {contact.channel === "url" ? <span className="sr-only"> {t("newTab")}</span> : null}
          </a>
        </p>
      ) : null}
    </div>
  );
}
