/**
 * A file picker can change while an upload or autofill is in flight.
 * Return a guard for the new selection so older work cannot update the form.
 */
export function startResumeSelection(selection: { current: number }): () => boolean {
  const id = ++selection.current;
  return () => selection.current === id;
}
