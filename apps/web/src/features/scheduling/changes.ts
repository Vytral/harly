/**
 * Invitations are changed from several dialogs and listed elsewhere on the same
 * page, which a router refresh does not reload.
 */
export const INVITATIONS_CHANGED = "harly:invitations-changed";

export function announceInvitationChange() {
  window.dispatchEvent(new Event(INVITATIONS_CHANGED));
}
