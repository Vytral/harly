/**
 * Whether a manual move offers to email the candidate: only a forward move
 * into a stage whose candidate updates are on. The same rule the server
 * applies (`candidateEmailKind`), so the choice is never offered for a move
 * that could not send.
 */
export function stageMoveOffersEmail(input: {
  fromOrder: number | null;
  toStage: { order: number; candidateUpdatesEnabled?: boolean };
}): boolean {
  return (
    input.toStage.candidateUpdatesEnabled === true &&
    input.fromOrder !== null &&
    input.toStage.order > input.fromOrder
  );
}
