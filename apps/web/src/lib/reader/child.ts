/** The reader process: one file, one answer, then it ends. See run.ts. */
import { writeFileSync } from "node:fs";

import { READER_TASKS, ReaderError, type ReaderTask } from "@/lib/reader/tasks";

// If the machine runs out of memory first, the kernel should end this process.
try {
  writeFileSync("/proc/self/oom_score_adj", "1000");
} catch {
  // Not Linux.
}

process.on("disconnect", () => process.exit(0));

process.once("message", async (message: { task: ReaderTask; bytes: Uint8Array }) => {
  const reply = (value: object) => process.send!(value, undefined, {}, () => process.exit(0));
  try {
    reply({ ok: true, value: await READER_TASKS[message.task](Buffer.from(message.bytes)) });
  } catch (error) {
    reply({
      ok: false,
      refused: error instanceof ReaderError,
      message: error instanceof Error ? error.message : String(error),
    });
  }
});

process.send!({ ready: true });
