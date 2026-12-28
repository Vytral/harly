// The web type check, as two processes: the application, then everything else.
//
// The application pass is `tsc` over what `next build` checks
// (tsconfig.build.json). The image is built with --max-old-space-size=4096, so
// this pass runs with less: it fails here, on a pull request, before an image
// build runs out of memory.
//
// The second pass reports only the files the first one did not check (tests,
// test support, e2e, scripts), which keeps its peak well below one `tsc` over
// the whole project.
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

import ts from "typescript";

/** The image build has 4096 MB; the 512 MB left over are the headroom. */
const APPLICATION_BUDGET_MB = 3584;
const REST_LIMIT_MB = 4096;

const self = fileURLToPath(import.meta.url);
const root = fileURLToPath(new URL("..", import.meta.url));

const host = {
  getCanonicalFileName: (name) => name,
  getCurrentDirectory: () => root,
  getNewLine: () => "\n",
};

function program(configName) {
  const config = ts.getParsedCommandLineOfConfigFile(
    `${root}${configName}`,
    { noEmit: true, incremental: false },
    {
      ...ts.sys,
      onUnRecoverableConfigFileDiagnostic: (diagnostic) => {
        throw new Error(ts.formatDiagnostic(diagnostic, host));
      },
    },
  );
  return ts.createProgram({
    rootNames: config.fileNames,
    options: config.options,
    configFileParsingDiagnostics: config.errors,
  });
}

function checkRest() {
  const checked = new Set(program("tsconfig.build.json").getSourceFiles().map((file) => file.fileName));
  const whole = program("tsconfig.json");
  const diagnostics = ts.sortAndDeduplicateDiagnostics([
    ...whole.getConfigFileParsingDiagnostics(),
    ...whole.getOptionsDiagnostics(),
    ...whole.getGlobalDiagnostics(),
    ...whole
      .getSourceFiles()
      .filter((file) => !checked.has(file.fileName))
      .flatMap((file) => [...whole.getSyntacticDiagnostics(file), ...whole.getSemanticDiagnostics(file)]),
  ]);
  if (diagnostics.length === 0) return;
  const format = process.stdout.isTTY ? ts.formatDiagnosticsWithColorAndContext : ts.formatDiagnostics;
  process.stdout.write(format(diagnostics, host));
  process.exitCode = 1;
}

function run(name, limit, args) {
  const child = spawnSync(process.execPath, [`--max-old-space-size=${limit}`, ...args], {
    cwd: root,
    stdio: ["inherit", "inherit", "pipe"],
    maxBuffer: 64 * 1024 * 1024,
  });
  const stderr = child.stderr?.toString() ?? "";
  process.stderr.write(stderr);
  if (child.status === 0) return true;
  if (/heap out of memory|Reached heap limit/.test(stderr)) {
    console.error(
      name === "application"
        ? `\nThe application's type check no longer fits in ${limit} MB. \`next build\` in the image has 4096 MB and would be next. Make the new types cheaper to check (see "Type-check cost" in CONTRIBUTING.md) instead of raising the budget.`
        : `\nThe type check of tests and scripts no longer fits in ${limit} MB (see "Type-check cost" in CONTRIBUTING.md).`,
    );
  }
  return false;
}

if (process.argv[2] === "rest") {
  checkRest();
} else {
  const tsc = fileURLToPath(import.meta.resolve("typescript/lib/tsc.js"));
  const application = run("application", APPLICATION_BUDGET_MB, [tsc, "-p", "tsconfig.build.json", "--noEmit"]);
  const rest = run("rest", REST_LIMIT_MB, [self, "rest"]);
  process.exitCode = application && rest ? 0 : 1;
}
