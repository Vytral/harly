/* eslint-disable @typescript-eslint/no-require-imports -- preloaded with --require */
// Preloaded by check-build-memory.mjs into every Node process of `next build`:
// each one records the largest heap that survived a full collection.
const fs = require("node:fs");
const path = require("node:path");
const v8 = require("node:v8");

const report = process.env.HARLY_BUILD_HEAP_REPORT;
if (report) {
  let profiler = new v8.GCProfiler();
  let peak = 0;
  profiler.start();
  const read = () => {
    for (const event of profiler.stop().statistics) {
      if (event.gcType === "MarkSweepCompact") peak = Math.max(peak, event.afterGC.heapStatistics.usedHeapSize);
    }
    // The name tells the compile from the type check.
    fs.appendFileSync(report, `${JSON.stringify({ pid: process.pid, process: path.basename(process.argv[1] || "node"), peak })}\n`);
    profiler = new v8.GCProfiler();
    profiler.start();
  };
  // Build workers are sometimes killed, so the figure is also written as it goes.
  setInterval(read, 5000).unref();
  process.on("exit", read);
}
