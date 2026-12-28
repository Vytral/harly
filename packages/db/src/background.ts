/**
 * Work started while answering a request and not awaited by it.
 *
 * On Workers a request owns its database connections, and the runtime stops
 * what nobody waits for once the response is gone. Pass such work to
 * `keepAlive`, and the request's scope (`withDatabaseScope`) stays open until it
 * settles. On Node there is no scope and this does nothing.
 *
 * Its own module so that a test which replaces `@harly/db` keeps it.
 */
export function keepAlive(work: unknown): void {
  const scope = globalThis.harlyDatabaseScope?.getStore() as { work?: Set<PromiseLike<unknown>> } | undefined;
  if (typeof (work as PromiseLike<unknown> | undefined)?.then === "function") {
    scope?.work?.add(work as PromiseLike<unknown>);
  }
}
