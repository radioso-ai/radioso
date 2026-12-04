import { describe, expect, it } from "vitest";

import {
  describeFinding,
  directionViolationsFrom,
  evaluateArchitectureRatchet,
  findCyclicModuleEdges,
  moduleEdgesFrom,
  updateArchitectureBaseline,
  type ArchitectureBaseline,
  type CruiseResult,
} from "../../scripts/checkArchitectureRatchet.mjs";

const cruise = (modules: Array<{ source: string; imports: string[] }>): CruiseResult => ({
  modules: modules.map(({ source, imports }) => ({
    source,
    dependencies: imports.map((resolved) => ({ resolved })),
  })),
});

const emptyBaseline = (): ArchitectureBaseline => ({
  moduleCycleEdges: [],
  violations: { "no-module-imports-app": [], "no-shared-imports-modules": [], "no-shared-imports-app": [] },
});

describe("moduleEdgesFrom", () => {
  it("collapses file imports into distinct module-to-module edges", () => {
    const edges = moduleEdgesFrom(
      cruise([
        { source: "src/modules/chat/a.ts", imports: ["src/modules/retrieval/public.ts", "src/modules/chat/b.ts"] },
        { source: "src/modules/chat/b.ts", imports: ["src/modules/retrieval/contracts/x.ts", "src/shared/y.ts"] },
        { source: "src/app/server/c.ts", imports: ["src/modules/chat/a.ts"] },
        { source: "src/modules/audit/d.ts", imports: ["../node_modules/.pnpm/zod/index.js"] },
      ]),
    );

    expect(edges).toEqual([{ from: "chat", to: "retrieval" }]);
  });

  it("follows an import into src/db through the repositories it imports to the module files they reach", () => {
    const edges = moduleEdgesFrom(
      cruise([
        { source: "src/modules/agents/service.ts", imports: ["src/db/repositories/agentRevisionRepository.ts"] },
        { source: "src/db/repositories/agentRevisionRepository.ts", imports: ["src/db/repositories/agentDraftMutation.ts"] },
        { source: "src/db/repositories/agentDraftMutation.ts", imports: ["src/modules/agentSkills/repository.ts"] },
        { source: "src/modules/agentSkills/repository.ts", imports: [] },
      ]),
    );

    expect(edges).toEqual([
      {
        from: "agents",
        to: "agentSkills",
        via: [
          "src/modules/agents/service.ts",
          "src/db/repositories/agentRevisionRepository.ts",
          "src/db/repositories/agentDraftMutation.ts",
          "src/modules/agentSkills/repository.ts",
        ],
      },
    ]);
  });

  it("keeps repositories that share a db helper apart, so each module reaches only what its own repository imports", () => {
    const edges = moduleEdgesFrom(
      cruise([
        { source: "src/modules/chat/a.ts", imports: ["src/db/repositories/messageRepository.ts"] },
        { source: "src/modules/documents/b.ts", imports: ["src/db/repositories/documentRepository.ts"] },
        { source: "src/db/repositories/messageRepository.ts", imports: ["src/db/repositories/sqlHelpers.ts", "src/modules/handoff/contracts/x.ts"] },
        { source: "src/db/repositories/documentRepository.ts", imports: ["src/db/repositories/sqlHelpers.ts", "src/modules/retrieval/contracts/y.ts"] },
        { source: "src/db/repositories/sqlHelpers.ts", imports: [] },
      ]),
    );

    expect(edges.map(({ from, to }) => `${from} -> ${to}`)).toEqual(["chat -> handoff", "documents -> retrieval"]);
  });

  it("names no db path for an edge the module also imports directly, and drops a path back into the importing module", () => {
    const edges = moduleEdgesFrom(
      cruise([
        { source: "src/modules/chat/a.ts", imports: ["src/db/repositories/conversationRepository.ts", "src/modules/handoff/public.ts"] },
        { source: "src/db/repositories/conversationRepository.ts", imports: ["src/modules/handoff/ownershipState.ts", "src/modules/chat/contracts/z.ts"] },
      ]),
    );

    expect(edges).toEqual([{ from: "chat", to: "handoff" }]);
  });

  it("names the shortest db path when several reach the same module", () => {
    const edges = moduleEdgesFrom(
      cruise([
        { source: "src/modules/routines/a.ts", imports: ["src/db/repositories/longRoute.ts", "src/db/repositories/shortRoute.ts"] },
        { source: "src/db/repositories/longRoute.ts", imports: ["src/db/repositories/middle.ts"] },
        { source: "src/db/repositories/middle.ts", imports: ["src/modules/agents/public.ts"] },
        { source: "src/db/repositories/shortRoute.ts", imports: ["src/modules/agents/contracts/x.ts"] },
      ]),
    );

    expect(edges).toEqual([
      {
        from: "routines",
        to: "agents",
        via: ["src/modules/routines/a.ts", "src/db/repositories/shortRoute.ts", "src/modules/agents/contracts/x.ts"],
      },
    ]);
  });

  it("follows a path into src/db on through the src/shared files it imports", () => {
    const edges = moduleEdgesFrom(
      cruise([
        { source: "src/modules/agents/service.ts", imports: ["src/db/repositories/agentRepository.ts"] },
        { source: "src/db/repositories/agentRepository.ts", imports: ["src/shared/infra/llm/providerTypes.ts"] },
        { source: "src/shared/infra/llm/providerTypes.ts", imports: ["src/shared/infra/llm/models.ts"] },
        { source: "src/shared/infra/llm/models.ts", imports: ["src/modules/embeddingProfiles/contracts/provider.ts"] },
      ]),
    );

    expect(edges).toEqual([
      {
        from: "agents",
        to: "embeddingProfiles",
        via: [
          "src/modules/agents/service.ts",
          "src/db/repositories/agentRepository.ts",
          "src/shared/infra/llm/providerTypes.ts",
          "src/shared/infra/llm/models.ts",
          "src/modules/embeddingProfiles/contracts/provider.ts",
        ],
      },
    ]);
  });

  it("leaves a module's direct import of src/shared to the direction rule", () => {
    const edges = moduleEdgesFrom(
      cruise([
        { source: "src/modules/chat/a.ts", imports: ["src/shared/infra/llm/providerTypes.ts"] },
        { source: "src/shared/infra/llm/providerTypes.ts", imports: ["src/modules/embeddingProfiles/contracts/provider.ts"] },
      ]),
    );

    expect(edges).toEqual([]);
  });
});

describe("findCyclicModuleEdges", () => {
  it("reports no edges for an acyclic graph", () => {
    expect(
      findCyclicModuleEdges([
        { from: "chat", to: "retrieval" },
        { from: "retrieval", to: "audit" },
      ]),
    ).toEqual([]);
  });

  it("reports every edge inside a cycle with the path that closes it, and no edge leaving the cycle", () => {
    const cyclic = findCyclicModuleEdges([
      { from: "audit", to: "chat" },
      { from: "chat", to: "retrieval" },
      { from: "retrieval", to: "audit" },
      { from: "retrieval", to: "settings" },
    ]);

    expect(cyclic.map(({ key }) => key)).toEqual(["audit -> chat", "chat -> retrieval", "retrieval -> audit"]);
    expect(cyclic.find(({ key }) => key === "chat -> retrieval")?.closedBy).toEqual(["retrieval", "audit", "chat"]);
  });

  it("finds a cycle that one of its edges closes through src/db", () => {
    const cyclic = findCyclicModuleEdges(
      moduleEdgesFrom(
        cruise([
          { source: "src/modules/agents/service.ts", imports: ["src/db/repositories/agentRevisionRepository.ts"] },
          { source: "src/db/repositories/agentRevisionRepository.ts", imports: ["src/modules/agentSkills/repository.ts"] },
          { source: "src/modules/agentSkills/repository.ts", imports: ["src/modules/agents/public.ts"] },
        ]),
      ),
    );

    expect(cyclic).toEqual([
      { key: "agents -> agentSkills", closedBy: ["agentSkills", "agents"] },
      { key: "agentSkills -> agents", closedBy: ["agents", "agentSkills"] },
    ]);
  });
});

describe("describeFinding", () => {
  const edges = [
    {
      from: "agents",
      to: "agentSkills",
      via: [
        "src/modules/agents/service.ts",
        "src/db/repositories/agentRevisionRepository.ts",
        "src/db/repositories/agentDraftMutation.ts",
        "src/modules/agentSkills/repository.ts",
      ],
    },
    { from: "agentSkills", to: "agents" },
  ];

  it("names the files of a new edge that runs through src/db", () => {
    expect(
      describeFinding({ kind: "module-cycle", key: "agents -> agentSkills", closedBy: ["agentSkills", "agents"] }, edges),
    ).toBe(
      [
        "agents -> agentSkills  (closed by agentSkills -> agents)",
        "    via src/modules/agents/service.ts -> src/db/repositories/agentRevisionRepository.ts -> src/db/repositories/agentDraftMutation.ts -> src/modules/agentSkills/repository.ts",
      ].join("\n"),
    );
  });

  it("names the db files on each step of the closing path that runs through src/db", () => {
    expect(
      describeFinding({ kind: "module-cycle", key: "agentSkills -> agents", closedBy: ["agents", "agentSkills"] }, edges),
    ).toBe(
      "agentSkills -> agents  (closed by agents -[src/db/repositories/agentRevisionRepository.ts, src/db/repositories/agentDraftMutation.ts]-> agentSkills)",
    );
  });

  it("names the edge and its files when a module-cycle entry carries no closing path", () => {
    expect(describeFinding({ kind: "module-cycle", key: "agents -> agentSkills" }, edges)).toBe(
      [
        "agents -> agentSkills",
        "    via src/modules/agents/service.ts -> src/db/repositories/agentRevisionRepository.ts -> src/db/repositories/agentDraftMutation.ts -> src/modules/agentSkills/repository.ts",
      ].join("\n"),
    );
  });

  it("names a closing step through src/shared by its db and shared files", () => {
    const sharedEdges = [
      {
        from: "agents",
        to: "embeddingProfiles",
        via: [
          "src/modules/agents/service.ts",
          "src/db/repositories/agentRepository.ts",
          "src/shared/infra/llm/providerTypes.ts",
          "src/modules/embeddingProfiles/contracts/provider.ts",
        ],
      },
      { from: "embeddingProfiles", to: "agents" },
    ];

    expect(
      describeFinding({ kind: "module-cycle", key: "embeddingProfiles -> agents", closedBy: ["agents", "embeddingProfiles"] }, sharedEdges),
    ).toBe(
      "embeddingProfiles -> agents  (closed by agents -[src/db/repositories/agentRepository.ts, src/shared/infra/llm/providerTypes.ts]-> embeddingProfiles)",
    );
  });

  it("keeps a direction finding to its rule and key", () => {
    expect(describeFinding({ kind: "no-module-imports-app", key: "modules/eval -> src/app/http/auth.ts" }, edges)).toBe(
      "no-module-imports-app: modules/eval -> src/app/http/auth.ts",
    );
  });
});

describe("directionViolationsFrom", () => {
  it("reports upward imports keyed by importing area and imported file", () => {
    const violations = directionViolationsFrom(
      cruise([
        { source: "src/modules/eval/routes.ts", imports: ["src/app/http/auth.ts", "src/shared/y.ts"] },
        { source: "src/shared/analytics/sink.ts", imports: ["src/modules/audit/contracts/index.ts", "src/app/config/env.ts"] },
        { source: "src/shared/clock.ts", imports: ["src/app/config/env.ts"] },
        { source: "src/app/server/deps.ts", imports: ["src/modules/eval/routes.ts"] },
        { source: "src/modules/a/x.ts", imports: ["src/modules/b/public.ts"] },
      ]),
    );

    expect(violations).toEqual({
      "no-module-imports-app": ["modules/eval -> src/app/http/auth.ts"],
      "no-shared-imports-modules": ["shared/analytics -> src/modules/audit/contracts/index.ts"],
      "no-shared-imports-app": ["shared -> src/app/config/env.ts", "shared/analytics -> src/app/config/env.ts"],
    });
  });

  it("keeps one entry when a file carrying a baselined import is split or moved within its module", () => {
    const before = directionViolationsFrom(
      cruise([{ source: "src/modules/auth/services/authService.ts", imports: ["src/app/config/env.ts"] }]),
    );
    const after = directionViolationsFrom(
      cruise([
        { source: "src/modules/auth/services/signIn.ts", imports: ["src/app/config/env.ts"] },
        { source: "src/modules/auth/domain/passwordReset.ts", imports: ["src/app/config/env.ts"] },
      ]),
    );

    expect(after).toEqual(before);
  });
});

describe("evaluateArchitectureRatchet", () => {
  it("passes when current findings match the baseline exactly", () => {
    const baseline: ArchitectureBaseline = {
      moduleCycleEdges: ["chat -> retrieval", "retrieval -> chat"],
      violations: { "no-module-imports-app": ["a -> b"], "no-shared-imports-modules": [] },
    };

    const result = evaluateArchitectureRatchet({
      cyclicEdges: [
        { key: "chat -> retrieval", closedBy: ["retrieval", "chat"] },
        { key: "retrieval -> chat", closedBy: ["chat", "retrieval"] },
      ],
      violations: { "no-module-imports-app": ["a -> b"], "no-shared-imports-modules": [] },
      baseline,
    });

    expect(result).toEqual({ added: [], stale: [] });
  });

  it("fails on a module edge that joins a cycle and on a new direction violation", () => {
    const result = evaluateArchitectureRatchet({
      cyclicEdges: [{ key: "chat -> retrieval", closedBy: ["retrieval", "chat"] }],
      violations: { "no-module-imports-app": [], "no-shared-imports-modules": ["src/shared/x.ts -> src/modules/a/public.ts"] },
      baseline: emptyBaseline(),
    });

    expect(result.added).toEqual([
      { kind: "module-cycle", key: "chat -> retrieval", closedBy: ["retrieval", "chat"] },
      { kind: "no-shared-imports-modules", key: "src/shared/x.ts -> src/modules/a/public.ts" },
    ]);
    expect(result.stale).toEqual([]);
  });

  it("fails on baseline entries that no longer occur, so a fixed edge cannot be re-exempted later", () => {
    const result = evaluateArchitectureRatchet({
      cyclicEdges: [],
      violations: { "no-module-imports-app": [], "no-shared-imports-modules": [] },
      baseline: {
        moduleCycleEdges: ["chat -> retrieval"],
        violations: { "no-module-imports-app": ["a -> b"], "no-shared-imports-modules": [] },
      },
    });

    expect(result.added).toEqual([]);
    expect(result.stale).toEqual([
      { kind: "module-cycle", key: "chat -> retrieval" },
      { kind: "no-module-imports-app", key: "a -> b" },
    ]);
  });
});

describe("updateArchitectureBaseline", () => {
  const current = {
    cyclicEdges: [{ key: "chat -> retrieval", closedBy: ["retrieval", "chat"] }],
    violations: { "no-module-imports-app": ["a -> b"], "no-shared-imports-modules": [] },
  };

  it("drops entries that no longer occur and refuses to add new ones", () => {
    const { baseline, refused } = updateArchitectureBaseline({
      ...current,
      baseline: {
        moduleCycleEdges: ["chat -> retrieval", "audit -> chat"],
        violations: { "no-module-imports-app": [], "no-shared-imports-modules": ["gone -> away"] },
      },
      allowGrowth: false,
    });

    expect(baseline).toEqual({
      moduleCycleEdges: ["chat -> retrieval"],
      violations: { "no-module-imports-app": [], "no-shared-imports-modules": [] },
    });
    expect(refused).toEqual([{ kind: "no-module-imports-app", key: "a -> b" }]);
  });

  it("records new entries only when growth is explicitly allowed", () => {
    const { baseline, refused } = updateArchitectureBaseline({ ...current, baseline: emptyBaseline(), allowGrowth: true });

    expect(baseline).toEqual({
      moduleCycleEdges: ["chat -> retrieval"],
      violations: { "no-module-imports-app": ["a -> b"], "no-shared-imports-modules": [] },
    });
    expect(refused).toEqual([]);
  });
});
