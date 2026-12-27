import { applyAgainSurfaces, portalActionSurfaces } from "./portal-actions";
import { portalMessageSurfaces } from "./portal-messages";
import { portalPageSurfaces } from "./portal-pages";
import { portalRouteSurfaces } from "./portal-routes";
import { invitationEmailSurface, schedulingSurfaces } from "./scheduling";
import { sideEffectSurfaces } from "./side-effects";

/** Every candidate-facing surface. Read surfaces run first, in this order. */
export const surfaces = [
  ...sideEffectSurfaces,
  invitationEmailSurface,
  ...portalPageSurfaces,
  ...portalRouteSurfaces,
  ...portalMessageSurfaces,
  ...portalActionSurfaces,
  ...applyAgainSurfaces,
  // Last: booking adds an interview the surfaces above would count.
  ...schedulingSurfaces,
];
