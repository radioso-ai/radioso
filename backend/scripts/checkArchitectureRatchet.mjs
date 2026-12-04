#!/usr/bin/env node
/**
 * Architecture ratchet.
 *
 * dependency-cruiser.config.cjs holds the boundary rules the codebase already meets, as errors.
 * Two rules in AGENTS.md are not met yet, so an error rule would fail every build or never be
 * turned on, and a warning would print every known offence on every lint run:
 *
 *   - Modules must not form import cycles. Dependency direction only means something when the
 *     module graph is acyclic; inside a cycle every module can reach every other.
 *   - Dependency direction: `src/modules` never imports `src/app`, and `src/shared` imports
 *     neither (DIRECTION_RULES below).
 *
 * This records today's offences in architectureRatchetBaseline.json and fails on any new one.
 * Cycles are checked between modules, not files: a file-level cycle baseline names the exact
 * cycle, which shifts whenever an unrelated import creates a shorter path through the same
 * files. A module edge is an import from one module's files into another's, either direct or
 * through `src/db`: repositories there are imported by modules and import module types back, so
 * a module file's import into `src/db` is followed through the `src/db` and `src/shared` files it
 * imports to the module files they reach. Each repository is followed on its own; treating
 * `src/db` as one node would join every module that uses any repository to every module any
 * repository imports. A module's own import of `src/shared` starts no path: a `src/shared` file
 * that imports a module is already a `no-shared-imports-modules` finding.
 *
 * Direction findings are keyed by the importing area (`modules/auth`, `shared/infra`) and the
 * imported file, so splitting or moving a file inside its module keeps its baselined entry.
 *
 * The baseline only shrinks. An entry that no longer occurs fails the build until it is
 * re-recorded with `--update`, so a fixed edge cannot quietly re-exempt the same edge later.
 * `--update` refuses to add entries unless `--allow-growth` is passed, so recording growth is
 * a deliberate act a reviewer sees in the diff.
 */
import { execFileSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import { isMainModule } from "./isMainModule.mjs";

export const DIRECTION_RULES = [
  {
    name: "no-module-imports-app",
    from: /^src\/modules\//,
    to: /^src\/app\//,
    remedy:
      "the application layer (composition, server, HTTP, config) assembles modules, so modules never import it; take the dependency as a constructor or route-factory argument wired in src/app/",
  },
  {
    name: "no-shared-imports-modules",
    from: /^src\/shared\//,
    to: /^src\/modules\//,
    remedy:
      "src/shared sits below every module, so it never imports one; move the shared type into src/shared, or move the code that needs the module into that module",
  },
  {
    name: "no-shared-imports-app",
    from: /^src\/shared\//,
    to: /^src\/app\//,
    remedy:
      "src/shared sits below the application layer, so it never imports it; take configuration as an argument from the caller in src/app/",
  },
];

const MODULE_CYCLE = "module-cycle";
const MODULE_PATH = /^src\/modules\/([^/]+)\//;
const DB_PATH = /^src\/db\//;
const FOLLOWED_FROM_DB = /^src\/(db|shared)\//;
const IMPORTING_AREA = /^src\/(modules|shared)\/(?:([^/]+)\/)?/;

/** `src/modules/auth/services/x.ts` -> `modules/auth`; `src/shared/infra/llm/y.ts` -> `shared/infra`. */
const importingAreaOf = (source) => {
  const [, layer, area] = IMPORTING_AREA.exec(source) ?? [];
  return area ? `${layer}/${area}` : layer;
};

const byKey = (left, right) => left.key.localeCompare(right.key);
const sortedUnique = (values) => [...new Set(values)].sort();

const moduleOf = (file) => MODULE_PATH.exec(file)?.[1];

/**
 * The module files a `src/db` file reaches by following only `src/db` and `src/shared` imports,
 * each with the shortest chain of those files that leads to it. Each repository is followed on
 * its own, so two repositories that share a helper reach only what each of them imports.
 */
const moduleFilesReachedFromDb = (dependenciesOf, entry) => {
  const chainTo = new Map([[entry, [entry]]]);
  const queue = [entry];
  const reached = [];
  while (queue.length > 0) {
    const file = queue.shift();
    for (const resolved of dependenciesOf.get(file) ?? []) {
      if (moduleOf(resolved)) reached.push([...chainTo.get(file), resolved]);
      if (!FOLLOWED_FROM_DB.test(resolved) || chainTo.has(resolved)) continue;
      chainTo.set(resolved, [...chainTo.get(file), resolved]);
      queue.push(resolved);
    }
  }
  return reached;
};

const shorterChain = (left, right) =>
  left.length !== right.length ? left.length < right.length : left.join("\n") < right.join("\n");

/**
 * Module-to-module edges. A direct import is an edge; so is an import into `src/db` whose
 * `src/db` and `src/shared` imports reach another module's file. An edge with no direct import
 * carries `via`: the shortest file chain from the importing module file through `src/db` to the
 * imported one.
 */
export const moduleEdgesFrom = (cruiseResult) => {
  const dependenciesOf = new Map(
    cruiseResult.modules.map((module) => [module.source, module.dependencies.map(({ resolved }) => resolved)]),
  );
  const reachedFromDb = new Map();
  const reachedFrom = (dbFile) => {
    if (!reachedFromDb.has(dbFile)) reachedFromDb.set(dbFile, moduleFilesReachedFromDb(dependenciesOf, dbFile));
    return reachedFromDb.get(dbFile);
  };

  const direct = new Set();
  const throughDb = new Map();
  for (const module of cruiseResult.modules) {
    const from = moduleOf(module.source);
    if (!from) continue;
    for (const resolved of dependenciesOf.get(module.source)) {
      const to = moduleOf(resolved);
      if (to && to !== from) direct.add(`${from} -> ${to}`);
      if (!DB_PATH.test(resolved)) continue;
      for (const chain of reachedFrom(resolved)) {
        const target = moduleOf(chain.at(-1));
        if (target === from) continue;
        const key = `${from} -> ${target}`;
        const via = [module.source, ...chain];
        if (!throughDb.has(key) || shorterChain(via, throughDb.get(key))) throughDb.set(key, via);
      }
    }
  }

  return sortedUnique([...direct, ...throughDb.keys()]).map((key) => {
    const [from, to] = key.split(" -> ");
    return direct.has(key) ? { from, to } : { from, to, via: throughDb.get(key) };
  });
};

const adjacencyOf = (edges) => {
  const adjacency = new Map();
  for (const { from, to } of edges) {
    if (!adjacency.has(from)) adjacency.set(from, []);
    if (!adjacency.has(to)) adjacency.set(to, []);
    adjacency.get(from).push(to);
  }
  return adjacency;
};

/** Tarjan's algorithm; returns node -> component id. */
const stronglyConnectedComponents = (adjacency) => {
  const component = new Map();
  const index = new Map();
  const lowLink = new Map();
  const stack = [];
  const onStack = new Set();
  let counter = 0;

  const visit = (node) => {
    index.set(node, counter);
    lowLink.set(node, counter);
    counter += 1;
    stack.push(node);
    onStack.add(node);
    for (const next of adjacency.get(node)) {
      if (!index.has(next)) {
        visit(next);
        lowLink.set(node, Math.min(lowLink.get(node), lowLink.get(next)));
      } else if (onStack.has(next)) {
        lowLink.set(node, Math.min(lowLink.get(node), index.get(next)));
      }
    }
    if (lowLink.get(node) !== index.get(node)) return;
    let member;
    do {
      member = stack.pop();
      onStack.delete(member);
      component.set(member, node);
    } while (member !== node);
  };

  for (const node of adjacency.keys()) if (!index.has(node)) visit(node);
  return component;
};

const shortestPath = (adjacency, start, goal) => {
  const previous = new Map([[start, null]]);
  const queue = [start];
  while (queue.length > 0) {
    const node = queue.shift();
    if (node === goal) break;
    for (const next of adjacency.get(node)) {
      if (previous.has(next)) continue;
      previous.set(next, node);
      queue.push(next);
    }
  }
  const path = [];
  for (let node = goal; node !== null; node = previous.get(node)) path.unshift(node);
  return path;
};

/** Every module edge that lies on a cycle, with the path back that closes it. */
export const findCyclicModuleEdges = (edges) => {
  const adjacency = adjacencyOf(edges);
  const component = stronglyConnectedComponents(adjacency);
  return edges
    .filter(({ from, to }) => component.get(from) === component.get(to))
    .map(({ from, to }) => ({ key: `${from} -> ${to}`, closedBy: shortestPath(adjacency, to, from) }))
    .sort(byKey);
};

export const directionViolationsFrom = (cruiseResult) =>
  Object.fromEntries(
    DIRECTION_RULES.map((rule) => {
      const keys = [];
      for (const module of cruiseResult.modules) {
        if (!rule.from.test(module.source)) continue;
        for (const dependency of module.dependencies) {
          if (rule.to.test(dependency.resolved)) keys.push(`${importingAreaOf(module.source)} -> ${dependency.resolved}`);
        }
      }
      return [rule.name, sortedUnique(keys)];
    }),
  );

const findingsOf = ({ cyclicEdges, violations }) => [
  ...cyclicEdges.map(({ key, closedBy }) => ({ kind: MODULE_CYCLE, key, closedBy })),
  ...Object.entries(violations).flatMap(([rule, keys]) => keys.map((key) => ({ kind: rule, key }))),
];

const baselineEntriesOf = (baseline) => [
  ...baseline.moduleCycleEdges.map((key) => ({ kind: MODULE_CYCLE, key })),
  ...Object.entries(baseline.violations).flatMap(([rule, keys]) => keys.map((key) => ({ kind: rule, key }))),
];

const identity = ({ kind, key }) => `${kind}|${key}`;

export const evaluateArchitectureRatchet = ({ cyclicEdges, violations, baseline }) => {
  const recorded = new Set(baselineEntriesOf(baseline).map(identity));
  const findings = findingsOf({ cyclicEdges, violations });
  const found = new Set(findings.map(identity));
  return {
    added: findings.filter((finding) => !recorded.has(identity(finding))),
    stale: baselineEntriesOf(baseline).filter((entry) => !found.has(identity(entry))),
  };
};

export const updateArchitectureBaseline = ({ cyclicEdges, violations, baseline, allowGrowth }) => {
  const recorded = new Set(baselineEntriesOf(baseline).map(identity));
  const keep = (kind, key) => allowGrowth || recorded.has(identity({ kind, key }));
  const refused = allowGrowth
    ? []
    : findingsOf({ cyclicEdges, violations })
        .filter((finding) => !recorded.has(identity(finding)))
        .map(({ kind, key }) => ({ kind, key }));
  return {
    baseline: {
      moduleCycleEdges: cyclicEdges.map(({ key }) => key).filter((key) => keep(MODULE_CYCLE, key)),
      violations: Object.fromEntries(
        Object.entries(violations).map(([rule, keys]) => [rule, keys.filter((key) => keep(rule, key))]),
      ),
    },
    refused,
  };
};

const BACKEND = fileURLToPath(new URL("..", import.meta.url));
const BASELINE_PATH = join(BACKEND, "scripts/architectureRatchetBaseline.json");
const REMEDY = {
  [MODULE_CYCLE]:
    "invert it: depend on a port the lower-level module owns, or move the shared type into that module's contracts",
  ...Object.fromEntries(DIRECTION_RULES.map((rule) => [rule.name, rule.remedy])),
};

const runDependencyCruiser = () => {
  const args = [
    join(BACKEND, "node_modules/dependency-cruiser/bin/dependency-cruise.mjs"),
    "--config",
    "dependency-cruiser.config.cjs",
    "--output-type",
    "json",
    "src",
  ];
  try {
    return execFileSync(process.execPath, args, { cwd: BACKEND, encoding: "utf8", maxBuffer: 256 * 1024 * 1024 });
  } catch (error) {
    // Boundary violations exit non-zero; `lint:boundaries` reports those, this only needs the graph.
    if (typeof error.stdout === "string" && error.stdout.trim().startsWith("{")) return error.stdout;
    throw error;
  }
};

/**
 * One finding as the failure output prints it. A module edge that runs through `src/db` names its
 * file chain on a second line, and a step of the closing path that does names the `src/db` and
 * `src/shared` files on it, so the import to change can be found. A module-cycle entry without
 * `closedBy` prints the edge alone.
 */
export const describeFinding = ({ kind, key, closedBy }, edges) => {
  if (kind !== MODULE_CYCLE) return `${kind}: ${key}`;
  const viaOf = new Map(edges.map(({ from, to, via }) => [`${from} -> ${to}`, via]));
  const step = (from, to) => {
    const followedFiles = viaOf.get(`${from} -> ${to}`)?.filter((file) => FOLLOWED_FROM_DB.test(file));
    return followedFiles ? ` -[${followedFiles.join(", ")}]-> ` : " -> ";
  };
  const closingPath = closedBy?.map((module, index) => (index === 0 ? module : `${step(closedBy[index - 1], module)}${module}`));
  const via = viaOf.get(key);
  return [
    closingPath ? `${key}  (closed by ${closingPath.join("")})` : key,
    ...(via ? [`    via ${via.join(" -> ")}`] : []),
  ].join("\n");
};

const run = () => {
  const args = process.argv.slice(2);
  const cruiseResult = JSON.parse(runDependencyCruiser());
  const edges = moduleEdgesFrom(cruiseResult);
  const current = {
    cyclicEdges: findCyclicModuleEdges(edges),
    violations: directionViolationsFrom(cruiseResult),
  };
  const baseline = JSON.parse(readFileSync(BASELINE_PATH, "utf8"));

  if (args.includes("--update")) {
    const updated = updateArchitectureBaseline({ ...current, baseline, allowGrowth: args.includes("--allow-growth") });
    writeFileSync(BASELINE_PATH, `${JSON.stringify(updated.baseline, null, 2)}\n`);
    const before = baselineEntriesOf(baseline).length;
    const after = baselineEntriesOf(updated.baseline).length;
    console.log(`Recorded ${after} architecture ratchet entries (was ${before}).`);
    if (updated.refused.length > 0) {
      console.error(`✖ Refused to record ${updated.refused.length} new entries; fix them, or pass --allow-growth:`);
      for (const entry of updated.refused) console.error(`  ${entry.kind}: ${entry.key}`);
      process.exitCode = 1;
    }
    return;
  }

  const { added, stale } = evaluateArchitectureRatchet({ ...current, baseline });
  if (added.length === 0 && stale.length === 0) {
    const counts = baselineEntriesOf(baseline).length;
    console.log(`✔ architecture ratchet: no new module cycles or direction violations (${counts} baselined)`);
    return;
  }
  for (const kind of [MODULE_CYCLE, ...DIRECTION_RULES.map((rule) => rule.name)]) {
    const found = added.filter((finding) => finding.kind === kind);
    if (found.length === 0) continue;
    console.error(kind === MODULE_CYCLE ? "✖ New module edges inside an import cycle:" : `✖ New ${kind} imports:`);
    for (const finding of found) console.error(`  ${describeFinding(finding, edges)}`);
    console.error(`  Fix: ${REMEDY[kind]}.`);
  }
  if (stale.length > 0) {
    console.error("✖ Baselined entries that no longer occur; re-record with `pnpm run lint:architecture:baseline`:");
    for (const entry of stale) console.error(`  ${entry.kind}: ${entry.key}`);
  }
  process.exitCode = 1;
};

if (isMainModule(import.meta.url)) run();
