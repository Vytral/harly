import { candidateLinkSurfaces } from "./candidate-links";
import { applyAgainSurfaces, portalActionSurfaces } from "./portal-actions";
import { portalMessageSurfaces } from "./portal-messages";
import { portalPageSurfaces } from "./portal-pages";
import { portalRouteSurfaces } from "./portal-routes";
import { selfServiceSurfaces, withdrawSurface } from "./portal-self-service";
import { sideEffectSurfaces } from "./side-effects";

/** Every candidate-facing surface. Read surfaces run first, in this order. */
export const surfaces = [
  ...sideEffectSurfaces,
  ...portalPageSurfaces,
  ...portalRouteSurfaces,
  ...portalMessageSurfaces,
  ...portalActionSurfaces,
  ...candidateLinkSurfaces,
  ...selfServiceSurfaces,
  ...applyAgainSurfaces,
  withdrawSurface,
];
