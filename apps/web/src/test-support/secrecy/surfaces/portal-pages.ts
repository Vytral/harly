import { defineSurface, type Surface } from "../surface";
import type { World } from "../worlds";

type Page = (props: never) => Promise<unknown>;

const page = (
  name: string,
  file: string,
  load: () => Promise<{ default: unknown }>,
  reveals: Surface["reveals"],
  props: (world: World) => Record<string, unknown> = () => ({}),
): Surface =>
  defineSurface({
    name,
    covers: { routes: [file] },
    reveals,
    observe: async (world) => ((await load()).default as Page)(props(world) as never),
  });

const params = (value: Record<string, string>, search: Record<string, string> = {}) => ({
  params: Promise.resolve(value),
  searchParams: Promise.resolve(search),
});

export const portalPageSurfaces: Surface[] = [
  page("portal dashboard", "(portal)/portal/dashboard/page.tsx", () => import("@/app/(portal)/portal/dashboard/page"), "after"),
  page("portal applications list", "(portal)/portal/applications/page.tsx", () => import("@/app/(portal)/portal/applications/page"), "after"),
  page(
    "portal application detail",
    "(portal)/portal/applications/[applicationId]/page.tsx",
    () => import("@/app/(portal)/portal/applications/[applicationId]/page"),
    "after",
    (world) => params({ applicationId: world.ids.application }),
  ),
  page("portal jobs list", "(portal)/portal/jobs/page.tsx", () => import("@/app/(portal)/portal/jobs/page"), "after"),
  page(
    "portal job detail (apply again)",
    "(portal)/portal/jobs/[jobId]/page.tsx",
    () => import("@/app/(portal)/portal/jobs/[jobId]/page"),
    "after",
    (world) => params({ jobId: world.ids.job }),
  ),
  // The shell around every page carries the unread count.
  page("portal notifications page", "(portal)/portal/notifications/page.tsx", () => import("@/app/(portal)/portal/notifications/page"), "after"),
  // The profile carries no application state, but the shell's unread count does.
  page("portal profile", "(portal)/portal/profile/page.tsx", () => import("@/app/(portal)/portal/profile/page"), "after", () => ({
    searchParams: Promise.resolve({}),
  })),
  page("portal entry redirect", "(portal)/portal/page.tsx", () => import("@/app/(portal)/portal/page"), "never"),
];
