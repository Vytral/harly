import "server-only";

/** A refusal whose `code` names a message under `server.imports.errors`. */
export class ImportError extends Error {
  constructor(
    readonly code: string,
    readonly runId?: string,
  ) {
    super(code);
    this.name = "ImportError";
  }
}
