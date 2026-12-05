/**
 * Client-side twin of `myApplicationSql` (applications/mine.ts): the pipeline
 * shows one job, so whether the viewer is on its hiring team is one boolean.
 */
export function isMyApplication(
  application: { ownerId: string | null },
  userId: string,
  onHiringTeam: boolean,
): boolean {
  return application.ownerId === userId || (application.ownerId === null && onHiringTeam);
}
