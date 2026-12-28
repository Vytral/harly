import { candidateLinkSurfaces } from "./candidate-links";
import { surveySurface } from "./survey";
import { offerRequestSurface } from "./offer-requests";
import { applyAgainSurfaces, portalActionSurfaces } from "./portal-actions";
import { portalMessageSurfaces } from "./portal-messages";
import { portalPageSurfaces } from "./portal-pages";
import { portalRouteSurfaces } from "./portal-routes";
import { selfServiceSurfaces, withdrawSurface } from "./portal-self-service";
import { invitationEmailSurface, schedulingSurfaces } from "./scheduling";
import { sideEffectSurfaces } from "./side-effects";
import { teamApiSurfaces } from "./team-api";

/** Every candidate-facing surface. Read surfaces run first, in this order. */
export const surfaces = [
  ...sideEffectSurfaces,
  ...teamApiSurfaces,
  invitationEmailSurface,
  ...portalPageSurfaces,
  ...portalRouteSurfaces,
  ...portalMessageSurfaces,
  ...portalActionSurfaces,
  ...candidateLinkSurfaces,
  surveySurface,
  ...selfServiceSurfaces,
  ...applyAgainSurfaces,
  // Booking adds an interview the surfaces above would count, and withdrawing
  // closes everything: these go last, in this order.
  ...schedulingSurfaces,
  offerRequestSurface,
  withdrawSurface,
];
