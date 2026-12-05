import Link from "next/link";
import { getTranslations } from "next-intl/server";

/**
 * A quiet line under a staff sign-in card for candidates who land there (for
 * example from a search result): it leads to the open jobs on the career site.
 * Render it only when the root board is published (`isRootBoardPublished`).
 */
export async function OpenPositionsLink() {
  const t = await getTranslations("accessLogin");
  return (
    <p>
      {t.rich("openPositions", {
        link: (chunks) => (
          <Link href="/" className="font-semibold text-foreground hover:underline">
            {chunks}
          </Link>
        ),
      })}
    </p>
  );
}
