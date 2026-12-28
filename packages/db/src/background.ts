/**
 * Work started while answering a request and not awaited by it.
 *
 * On Workers a request owns its database connections, and the runtime stops
 * what nobody waits for once the response is gone. Pass such work to
 * `keepAlive`, and the request's scope (`withDatabaseScope`) stays open until it
 * settles. On Node there is no scope and this does nothing.
 *
 * `origin` is a fixed name for the log when the work is left unfinished. Never
 * put request or record data in it.
 *
 * Its own module so that a test which replaces `@harly/db` keeps it.
 */
export function keepAlive(work: unknown, origin: string): void {
  const scope = globalThis.harlyDatabaseScope?.getStore() as { work?: Map<PromiseLike<unknown>, string> } | undefined;
  if (typeof (work as PromiseLike<unknown> | undefined)?.then === "function") {
    scope?.work?.set(work as PromiseLike<unknown>, origin);
  }
}
