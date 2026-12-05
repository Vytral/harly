/**
 * A teammate's profile page. The username is the readable address; a member
 * who never picked one is reached by their user id, so every directory row
 * opens a profile.
 */
export function personProfileHref(person: { id: string; username: string | null }): string {
  return `/people/${encodeURIComponent(person.username ?? person.id)}`;
}
