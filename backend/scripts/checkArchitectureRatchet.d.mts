export type CruiseResult = {
  modules: Array<{ source: string; dependencies: Array<{ resolved: string }> }>;
};

/**
 * `via`, on an edge with no direct import: the file chain from the importing module file through
 * `src/db` (and any `src/shared` files it imports) to the imported module file.
 */
export type ModuleEdge = { from: string; to: string; via?: string[] };

export type CyclicModuleEdge = { key: string; closedBy: string[] };

export type RatchetedViolations = Record<string, string[]>;

export type ArchitectureBaseline = {
  moduleCycleEdges: string[];
  violations: RatchetedViolations;
};

/** `closedBy`: the module path back that closes a cycle; absent on direction findings and baseline entries. */
export type RatchetEntry = { kind: string; key: string; closedBy?: string[] };

export type DirectionRule = { name: string; from: RegExp; to: RegExp; remedy: string };

export const DIRECTION_RULES: readonly DirectionRule[];

export function moduleEdgesFrom(cruiseResult: CruiseResult): ModuleEdge[];

export function findCyclicModuleEdges(edges: readonly ModuleEdge[]): CyclicModuleEdge[];

export function directionViolationsFrom(cruiseResult: CruiseResult): RatchetedViolations;

export function describeFinding(finding: RatchetEntry, edges: readonly ModuleEdge[]): string;

export function evaluateArchitectureRatchet(input: {
  cyclicEdges: readonly CyclicModuleEdge[];
  violations: RatchetedViolations;
  baseline: ArchitectureBaseline;
}): { added: RatchetEntry[]; stale: RatchetEntry[] };

export function updateArchitectureBaseline(input: {
  cyclicEdges: readonly CyclicModuleEdge[];
  violations: RatchetedViolations;
  baseline: ArchitectureBaseline;
  allowGrowth: boolean;
}): { baseline: ArchitectureBaseline; refused: RatchetEntry[] };
