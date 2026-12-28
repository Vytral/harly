import "server-only";

/**
 * Reads an outsider's PDF or DOCX in a process of its own, one at a time, and
 * stops it when it takes more memory or time than any resume needs. What a file
 * contains does not matter: the parser cannot be interrupted or bounded from
 * inside, and what it allocates is outside the JavaScript heap.
 *
 * Cloudflare Workers cannot start a process: there the task runs in place, with
 * its own limits only, inside what the platform gives a request. So do tests
 * and `pnpm dev`. In production a missing reader means the file is not read.
 */
import { execFile, fork, type ChildProcess } from "node:child_process";
import { existsSync } from "node:fs";
import { readFile } from "node:fs/promises";
import path from "node:path";

import { createLogger } from "@/lib/logger";
import { MAX_ATTEMPTS, readingMark } from "@/lib/reader/marks";
import { READER_TASKS, ReaderError, type ReaderResult, type ReaderTask } from "@/lib/reader/tasks";

export { ReaderError };

const log = createLogger("file-reader");

export const READER_LIMITS = {
  memoryBytes: 512 * 1024 * 1024,
  // The largest ordinary resumes tried take under half a second.
  timeMs: 6_000,
  /** Opening a contract before signing or merging it: larger, and asked for by the team. */
  checkTimeMs: 20_000,
  /** Files waiting for their turn; beyond this they are not read now. */
  waiting: 24,
  pollMs: 25,
  /** Tests only: a reader to start instead of the built one, outside production too. */
  script: null as string | null,
};

const COULD_NOT_BE_READ = "the file could not be read within the memory and time allowed";

function readerPath(): string | null {
  if (process.env.HARLY_WORKERS_RUNTIME === "1") return null;
  const production = process.env.NODE_ENV === "production";
  const named = READER_LIMITS.script;
  if (!production && !named) return null;
  const built = named ?? path.join(process.cwd(), "reader", "reader.mjs");
  return existsSync(/* turbopackIgnore: true */ built) ? built : production ? "" : null;
}

/** In place there is nothing to stop: this only lets the caller go on. */
function withTimeout<T>(work: Promise<T>, ms: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new ReaderError(`reading the file timed out after ${ms} ms`)), ms);
  });
  work.catch(() => {});
  return Promise.race([work, timeout]).finally(() => clearTimeout(timer));
}

/** Resident memory of a process, in bytes; 0 when it is gone. */
async function residentBytes(pid: number): Promise<number> {
  if (process.platform === "linux") {
    const status = await readFile(`/proc/${pid}/status`, "utf8").catch(() => "");
    return Number(/^VmRSS:\s+(\d+)/m.exec(status)?.[1] ?? 0) * 1024;
  }
  return new Promise((resolve) => {
    execFile("ps", ["-o", "rss=", "-p", String(pid)], (error, out) =>
      resolve(error ? 0 : Number(out.trim()) * 1024),
    );
  });
}

type Reply = { ready: true } | { ok: true; value: unknown } | { ok: false; refused: boolean; message: string };

/** The reader was stopped, or died, on this file. */
class ReaderStopped extends ReaderError {
  constructor(readonly reason: string, retryLater: boolean) {
    super(COULD_NOT_BE_READ, retryLater);
  }
}

function runChild(script: string, task: ReaderTask, buffer: Buffer): Promise<unknown> {
  return new Promise((resolve, reject) => {
    let child: ChildProcess;
    try {
      child = fork(/* turbopackIgnore: true */ script, [], {
        // Nothing of the app's environment: no secrets, no database address.
        env: { NODE_ENV: "production" },
        execArgv: ["--max-old-space-size=384"],
        serialization: "advanced",
        stdio: ["ignore", "ignore", "ignore", "ipc"],
      });
    } catch {
      reject(new ReaderError("the file reader could not be started", true));
      return;
    }
    let done = false;
    let poll: ReturnType<typeof setTimeout> | undefined;
    const finish = (settle: () => void) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      clearTimeout(poll);
      child.kill("SIGKILL");
      settle();
    };
    const stop = (reason: string) => {
      if (done) return;
      log.warn({ task, size: buffer.byteLength, reason }, "file reader stopped");
      finish(() => reject(new ReaderStopped(reason, false)));
    };
    const watch = async () => {
      if (done) return;
      if (child.pid && (await residentBytes(child.pid)) > READER_LIMITS.memoryBytes) {
        stop("memory");
        return;
      }
      if (!done) poll = setTimeout(watch, READER_LIMITS.pollMs);
    };

    const timer = setTimeout(
      () => stop("time"),
      task === "pdf-check" ? READER_LIMITS.checkTimeMs : READER_LIMITS.timeMs,
    );
    child.on("message", (reply: Reply) => {
      if ("ready" in reply) {
        child.send({ task, bytes: buffer }, (error) => error && stop("send"));
        void watch();
        return;
      }
      finish(() =>
        reply.ok
          ? resolve(reply.value)
          : reject(reply.refused ? new ReaderError(reply.message) : new Error(reply.message)),
      );
    });
    child.on("error", () => finish(() => reject(new ReaderError("the file reader could not be started", true))));
    child.on("exit", (code, signal) => stop(`exit ${signal ?? code}`));
  });
}

// One file at a time, so that several uploads cannot add up.
let busy = false;
const queue: Array<() => void> = [];

async function inTurn<T>(first: boolean, work: () => Promise<T>): Promise<T> {
  if (busy) {
    if (!first && queue.length >= READER_LIMITS.waiting) {
      throw new ReaderError("too many files are waiting to be read; try again shortly", true, true);
    }
    await new Promise<void>((resolve) => (first ? queue.unshift(resolve) : queue.push(resolve)));
  }
  busy = true;
  try {
    return await work();
  } finally {
    const next = queue.shift();
    if (next) next();
    else busy = false;
  }
}

/** True while a file is being read: work that can wait should. */
export const readerBusy = () => busy;

async function marked(task: ReaderTask, buffer: Buffer, work: () => Promise<unknown>) {
  const mark = readingMark(task, buffer);
  const note = (step: Promise<unknown>) =>
    step.catch((error) => log.error({ err: error }, "could not record a file reading"));
  // Without the database nothing is read: a file that cannot be written down
  // could be read for ever.
  let attempt: number;
  try {
    attempt = await mark.begin();
  } catch (error) {
    log.error({ err: error }, "could not record a file reading");
    throw new ReaderError("the file cannot be read now", true);
  }
  if (attempt > MAX_ATTEMPTS) throw new ReaderError(COULD_NOT_BE_READ);
  try {
    const value = await work();
    await note(mark.clear());
    return value;
  } catch (error) {
    if (!(error instanceof ReaderStopped)) {
      await note(mark.clear());
      throw error;
    }
    // A slow server must not leave a contract impossible to sign: for a check,
    // only memory is remembered.
    if (task === "pdf-check" && error.reason === "time") {
      await note(mark.clear());
      throw error;
    }
    // Out of time may only mean a busy server: one more try, later.
    if (error.reason === "time" && attempt < MAX_ATTEMPTS) throw new ReaderStopped(error.reason, true);
    await note(mark.condemn());
    throw error;
  }
}

export async function readInReader<T extends ReaderTask>(
  task: T,
  buffer: Buffer,
): Promise<ReaderResult<T>> {
  const script = readerPath();
  if (script === "") {
    log.error("the file reader is not built (pnpm build); files are not read");
    throw new ReaderError("the file reader is not available on this installation", true);
  }
  const inPlace = () => withTimeout(READER_TASKS[task](buffer) as Promise<unknown>, READER_LIMITS.timeMs);
  const value =
    script === null
      ? process.env.HARLY_WORKERS_RUNTIME === "1"
        ? await marked(task, buffer, inPlace)
        : await inPlace()
      : // Checks before signing or merging are somebody waiting: they go first.
        await inTurn(task === "pdf-check", () =>
          marked(task, buffer, () => runChild(script, task, buffer)),
        );
  return value as ReaderResult<T>;
}

/**
 * Call before pdf-lib opens a PDF that somebody else may have written. Returns
 * its page count, for callers that need nothing else.
 */
export async function assertPdfCanBeOpened(buffer: Buffer | Uint8Array): Promise<number> {
  return readInReader("pdf-check", Buffer.from(buffer));
}
