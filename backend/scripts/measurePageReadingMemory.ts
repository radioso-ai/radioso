/**
 * Measures the document worker's memory peak on a figure-heavy PDF: reading its pages (the real
 * layout read, page and picture drawing, with a stand-in reader that makes no model call but holds
 * each request as long as one would) and capturing its pictures (the real picture read and
 * re-encoding, with in-memory rows and storage). Each phase runs in a fresh `node` process against
 * the compiled backend, as the deployed worker runs, with the worker's own modules loaded first,
 * so its idle footprint is the baseline.
 *
 *   pnpm run measure:page-reading-memory               # prints each run's peaks and the medians
 *   pnpm run measure:page-reading-memory -- --check    # also fails past the ceiling
 *   pnpm run measure:page-reading-memory -- --runs 5   # more runs, for a steadier median
 *
 * The ceiling is on the median growth of the resident set above the idle baseline. Resident memory
 * is counted the deployed worker's way on Linux only: run it in a Linux container (see the
 * documents module's README) before comparing with the ceiling.
 */
import { spawn } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import { buildFigureHeavyManual } from "../tests/support/figureHeavyPdf.js";

const PHASES = ["page-reading", "picture-capture"] as const;
type Phase = (typeof PHASES)[number];

/**
 * What a phase may add to the worker's resident set, at the median of the runs. On one vCPU,
 * reading this manual's pages adds about 245 to 310 MiB (median about 270) and capturing its
 * pictures, three copies each, about 265 to 300; drawing four pages at once, each picture region
 * decoded anew, adds about 370 to 400 and fails the worker at 512 MiB. Allocator fragmentation
 * moves a single run by some 30 MiB either way, so the ceiling leaves room for that above the
 * medians.
 */
const PHASE_GROWTH_CEILING_MIB = 320;
const DEFAULT_RUNS = 3;

interface PhaseMeasurement {
  phase: Phase;
  idleRssMib: number;
  peakRssMib: number;
  growthMib: number;
  containerPeakMib?: number;
  peakArrayBuffersMib: number;
  peakHeapUsedMib: number;
  durationMs: number;
  outputs: number;
  outputDigest: string;
}

const PHASE_SCRIPT = fileURLToPath(new URL("./pageReadingMemoryPhase.mjs", import.meta.url));

const runPhase = (phase: Phase, file: string): Promise<PhaseMeasurement> =>
  new Promise((resolve, reject) => {
    // Plain node, with no TypeScript loader: a loader's own memory would count against every module the phase loads.
    const child = spawn(process.execPath, ["--expose-gc", PHASE_SCRIPT, "--phase", phase, "--file", file, "--as-worker"], {
      stdio: ["ignore", "pipe", "inherit"],
    });
    let output = "";
    child.stdout.on("data", (data: Buffer) => {
      output += data.toString();
    });
    child.on("error", reject);
    child.on("exit", (code) => {
      if (code !== 0) reject(new Error(`The ${phase} phase exited with ${code ?? "a signal"}`));
      else resolve(JSON.parse(output.trim().split("\n").at(-1) ?? "{}") as PhaseMeasurement);
    });
  });

const median = (values: number[]): number => {
  const sorted = [...values].sort((left, right) => left - right);
  const middle = sorted[Math.floor(sorted.length / 2)];
  if (middle === undefined) throw new Error("No run measured: there is no median to check");
  return middle;
};

/** `--runs N`, a whole number from 1; anything else stops the measurement rather than measuring nothing. */
const runsWanted = (): number => {
  const at = process.argv.indexOf("--runs");
  if (at < 0) return DEFAULT_RUNS;
  const runs = Number(process.argv[at + 1]);
  if (!Number.isInteger(runs) || runs < 1) throw new Error(`--runs takes a whole number from 1, not ${process.argv[at + 1] ?? "nothing"}`);
  return runs;
};

const main = async (): Promise<void> => {
  const runs = runsWanted();
  const directory = mkdtempSync(join(tmpdir(), "page-reading-memory-"));
  try {
    const manual = join(directory, "manual.pdf");
    const pdf = await buildFigureHeavyManual();
    writeFileSync(manual, pdf);
    console.log(`Figure-heavy manual: ${(pdf.length / 1024 / 1024).toFixed(1)} MiB, ${runs} run(s) per phase`);
    const results: PhaseMeasurement[] = [];
    for (const phase of PHASES) {
      for (let run = 0; run < runs; run += 1) results.push(await runPhase(phase, manual));
    }
    console.table(results);
    const medians = PHASES.map((phase) => {
      const ofPhase = results.filter((result) => result.phase === phase);
      return { phase, medianPeakRssMib: median(ofPhase.map((result) => result.peakRssMib)), medianGrowthMib: median(ofPhase.map((result) => result.growthMib)) };
    });
    console.table(medians);
    const over = medians.filter((result) => result.medianGrowthMib > PHASE_GROWTH_CEILING_MIB);
    if (process.argv.includes("--check") && over.length > 0) {
      console.error(`Past the ${PHASE_GROWTH_CEILING_MIB} MiB ceiling: ${over.map((result) => `${result.phase} +${result.medianGrowthMib} MiB`).join(", ")}`);
      process.exitCode = 1;
    }
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
};

await main();
