import "server-only";

import { headers } from "next/headers";
import { redirect } from "next/navigation";
import type { Route } from "next";

import { withPortalDestination } from "@/lib/portal-destination";
import { PORTAL_DESTINATION_HEADER } from "@/lib/proxy-routes";

/** For portal pages without a session: sign in, then come back here. */
export async function redirectToPortalLogin(): Promise<never> {
  const destination = (await headers()).get(PORTAL_DESTINATION_HEADER);
  redirect(withPortalDestination("/portal/login", destination) as Route);
}
