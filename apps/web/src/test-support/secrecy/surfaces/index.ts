import { applyAgainSurfaces, portalActionSurfaces } from "./portal-actions";
import { portalPageSurfaces } from "./portal-pages";
import { portalRouteSurfaces } from "./portal-routes";
import { sideEffectSurfaces } from "./side-effects";

/** Every candidate-facing surface. Read surfaces run first, in this order. */
export const surfaces = [
  ...sideEffectSurfaces,
  ...portalPageSurfaces,
  ...portalRouteSurfaces,
  ...portalActionSurfaces,
  ...applyAgainSurfaces,
];
