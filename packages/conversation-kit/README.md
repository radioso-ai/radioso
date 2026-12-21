# @radioso/conversation-kit

Composable wiring for the standalone conversation packages. You bring a
`modelGateway`; the kit assembles the conversation engine, in-memory stores,
directive matching, and portable authoring stores into a running conversation.
A model is the only thing it needs from you — there is no database, web
framework, or account system to stand up first.

## Entry points

The root entry runs anywhere ES modules do: Node, Deno, Cloudflare Workers, the
browser. Anything that wants a filesystem or an HTTP server lives behind its own
subpath, so you import it when your host has one.

| Import | What it gives you |
|---|---|
| `@radioso/conversation-kit` | The kit, the SDK client, authoring types, and the default ports. |
| `@radioso/conversation-kit/server` | `createConversationKitServer`, the HTTP host, on `node:http`. |
| `@radioso/conversation-kit/node` | `FileConversationKitAuthoringStore`, which keeps authoring in a file. |

`tests/entryPoints.test.ts` holds each entry point to a declared budget of what it
may load, so widening one is an explicit edit.

## Model provider

The kit reaches your model through a single `complete` method, so any provider SDK,
gateway, or local model works. Pass `modelGateway` and the kit uses it as given:

```ts
import { createConversationKit } from "@radioso/conversation-kit";

const modelGateway = {
  async complete({ systemPrompt, messages, metadata }) {
    // Call whatever you run: another provider's SDK, a gateway, a local model.
    return { text: await yourModel(systemPrompt, messages), metadata };
  },
};

const kit = createConversationKit({ modelGateway });
```

The same plain gateway value composes with `createConversationKit`,
`createConversationKitClient`, and `createConversationKitServer` alike. The
examples below take `modelGateway` from here.

## Hello World

```ts
import { createConversationKitClient } from "@radioso/conversation-kit";

const client = createConversationKitClient({ modelGateway });

const agent = client.createAgent({
  name: "Hello World",
  instructions: ["Greet developers clearly."],
});

client.addDirective(agent.id, {
  name: "concise",
  condition: { kind: "always" },
  action: "Keep the answer concise.",
});

const session = client.createSession({ agentId: agent.id });
const reply = await client.sendMessage({
  sessionId: session.id,
  message: "Can you run without the Radioso backend?",
});

console.log(reply.answer);
```

## Authoring Persistence

The SDK uses a transient authoring store by default. Pass the file-backed adapter
to keep agents, directives, and routines across process restarts. It lives on the
`/node` subpath because it is the one piece of the kit that needs a filesystem.

```ts
import { createConversationKitClient } from "@radioso/conversation-kit";
import { FileConversationKitAuthoringStore } from "@radioso/conversation-kit/node";

const authoringStore = new FileConversationKitAuthoringStore({
  path: "./conversation-authoring.json",
});

const client = createConversationKitClient({ authoringStore, modelGateway });

const agent = client.getAgent("agent_support") ?? client.createAgent({
  id: "agent_support",
  name: "Support",
});

client.createDirective(agent.id, {
  name: "tone",
  condition: { kind: "always" },
  action: "Use a calm support tone.",
});
```

### Handling directive conflicts

When directive coherence enforcement rejects a create or update, identify the
structured rejection with the kit's guard. It deliberately does not require an
`instanceof` check against an implementation package.

```ts
import {
  createConversationKitClient,
  isDirectiveCoherenceError,
} from "@radioso/conversation-kit";

const client = createConversationKitClient({
  modelGateway,
  directiveCoherence: { enabled: true },
});
const agent = client.createAgent({
  id: "agent_support",
  name: "Support",
});

try {
  await client.createDirective(agent.id, {
    name: "brief",
    condition: { kind: "always" },
    action: "Keep replies brief.",
  });
} catch (error) {
  if (isDirectiveCoherenceError(error)) {
    console.log(error.verdict.conflicts);
  } else {
    throw error;
  }
}
```

Any object satisfying `ConversationKitAuthoringStore` works here, so a host that
already has a database points the kit at that instead.

## Skills

A skill is a named capability a turn can run. Register the definitions with
`skills` and pair each name with a handler in `localSkills`; a handler receives the
resolved arguments and returns a settled outcome.

Two things pick the skill for a turn, in this order:

1. **Explicit metadata.** `metadata.skillName` (or `metadata.selectedSkills`) on the
   turn selects those skills. Your caller took the decision, so it wins.
2. **An authored directive binding.** Otherwise a matched directive whose `binding`
   names a registered skill claims the turn. This is the automatic path: behavior is
   authored ("when the user asks about an order, run `order_lookup`"), never a
   free-form model tool pick.

If neither applies, no skill runs and the turn composes an ordinary reply.

```ts
import { createConversationKit } from "@radioso/conversation-kit";

const kit = createConversationKit({
  modelGateway,
  skills: [{ name: "order_lookup", description: "Look up an order's status." }],
  localSkills: new Map([
    ["order_lookup", async ({ input }) => ({
      disposition: "settled",
      outcome: { status: "completed", outputs: { eta: "tomorrow", orderId: input.orderId } },
    })],
  ]),
  directives: [
    {
      name: "order_status",
      condition: { kind: "always" },
      action: "Answer with the order's status.",
      binding: { kind: "skill", skillName: "order_lookup" },
    },
  ],
});

const reply = await kit.runTurn({ sessionId: "s1", message: "Where is order A-1?" });
```

### Declared handler input

Give a turn-level skill a scalar field declaration when its handler needs facts
from the conversation. The kit extracts only those fields, validates them before
dispatch, and gives the handler canonical values. This keeps the parsing rule in
one multilingual model call instead of in every handler.

```ts
const kit = createConversationKit({
  modelGateway,
  skills: [{
    name: "book_haircut",
    inputSchema: {
      fields: [
        { name: "calendar_date", type: "date", required: true },
        {
          name: "haircut_style",
          type: "string",
          required: false,
          permittedValues: ["Short", "Long"],
        },
      ],
    },
  }],
  localSkills: new Map([
    ["book_haircut", async ({ input }) => {
      // input.calendar_date is YYYY-MM-DD; haircut_style is "Short" or "Long" when present.
      return { disposition: "settled", outcome: { status: "completed" } };
    }],
  ]),
});
```

When a required field is absent or rejected, the handler is not called. The turn
still gets a normal composed reply and its result includes `awaitingSkillInput`,
with the skill name, outstanding field declarations, choices, and whether each
field was absent or rejected. All selected skills wait: if one needs input, none
of them dispatch for that turn.

`awaitingSkillInput` is a report, not a saved engine state. An `always` directive
will select the skill again on the next turn and can recover the answer from the
conversation. A contextual directive may not match a bare reply, so a host that
needs guaranteed retry should retain the report and force the skill on its next
turn with selection metadata or `SelectedSkill.input`.

Routines run skills too. A `skill` step names the skill, `inputBindings` builds its
arguments from a literal, a routine variable (`variableRef`), several routine
variables joined into one text value (`variableRefs`: in order, one space apart,
empty ones skipped, omitted when all are empty), or a turn context
variable (`contextVariableRef`), and `outputAssignments` stores result fields back
into routine variables — which `{{slot.<name>}}` in a later step's instruction reads.
The step is transit: the routine dispatches it and advances on the same turn,
including onto a failure edge when the skill fails or is not registered.

```ts
const runLookup = {
  id: "run_lookup",
  kind: "skill",
  skillName: "order_lookup",
  inputBindings: {
    orderId: { kind: "variableRef", ref: "orderId" },
    channel: { kind: "literal", value: "chat" },
  },
  outputAssignments: { eta: "eta" },
};
```

A handler a routine step calls also receives `inputOrigins`, keyed like `input`:
`literal` for a value the author wrote, `slot` for a routine variable, and
`context` for a turn context variable. A routine variable counts as `slot` even
when a tool output filled it, so treat `slot` and `context` values as visitor
input, for example by escaping them before they go into HTML. A skill executor
port gets the same map as `collectedOrigins`.

Pass `routineSkillDispatcher` to run routine skill steps through your own executor
instead of the local handlers.

## Routines

Routines are stateful, multi-step flows. The kit wires the routine runner and an
activator so authored routines actually run: pass `routineRegistrations` — each a
routine plus a host-owned `activates` predicate that decides when it starts (an
explicit signal, an LLM intent check, etc.; activation logic lives in your code,
not the engine). Once a routine is active the engine resumes it across turns until
it reaches a terminal step.

`routineStore`, `routineSelector`, `routineRenderer`, and `routineRunner` are all
replaceable ports. The default store is in memory, so a host that runs across
processes supplies a durable `routineStore` to preserve active state; that store
also owns routine expiry and TTL. The selector and renderer feed the default runner.
When a turn renders the same chat step the user was answering, their reply did not
satisfy it, and the runner passes the renderer `reask.missingSlots` — the step's slots
still unfilled — so a renderer of your own can ask again for what is missing.
Past the re-ask limit it adds `reask.exhausted`, and the reply asks differently. On a
routine with a hand-off end, a step still unanswered a turn later ends the routine
`stuck`: the runner passes the renderer `stuckHandoff: true` with no steering, the
reply tells the visitor a person continues the conversation, and the turn's
`handoff` carries `terminalKind: "stuck"`.
An ending's reply hears what the run did: the status each tool step on its turn
reported, and whether the request reached anyone outside the chat. The default skill
dispatcher runs local handlers whose effects it can't see, so it implements no
`actsOutsideConversation`: a tool step from an earlier turn never counts as passing
the request on, and on the ending's turn a step counts unless it reported `failed`,
`cancelled`, or `expired`, or its result says `actsOutsideConversation: false`. Supply a `routineSkillDispatcher` with
`actsOutsideConversation(skillName)` to count an earlier turn's outside-acting skills.
The kit wires no consent port, so a routine that carries `consents` never asks one: a
`consent` step takes its decline path, and the slots it covers stay empty. Supply a
`routineRunner` built with a `consent` port to ask them.
When you supply `routineRunner`, it owns its routine list instead.

The kit also accepts engine capability ports for steering, turn interpretation,
retrieval work, routine reentry and slot correction, and clarification. Supply the
implementation for one and the engine runs that capability on every turn.

```ts
import { createConversationKit, type RoutineRegistration } from "@radioso/conversation-kit";

const signup: RoutineRegistration = {
  routine: {
    id: "signup",
    rootStepId: "ask_name",
    steps: [
      { id: "ask_name", kind: "chat", action: "Ask the user for their name." },
      { id: "done", kind: "terminal", action: "Thank the user and end." },
    ],
    transitions: [{ from: "ask_name", to: "done", condition: "the user provided their name" }],
  },
  trigger: {
    description: "The user wants to sign up.",
    priority: 0,
  },
};

const kit = createConversationKit({
  modelGateway,
  routineRegistrations: [signup],
});
```

## Local Server

`createConversationKitServer` puts the same kit behind HTTP. It comes from the
`/server` subpath, which is where `node:http` enters the picture:

```ts
import { createConversationKitServer } from "@radioso/conversation-kit/server";

const server = createConversationKitServer({ kit });
const { url } = await server.listen({ host: "127.0.0.1", port: 8787 });
```

Then send a turn:

```bash
curl -s http://127.0.0.1:8787/turn \
  -H 'Content-Type: application/json' \
  -d '{"message":"Hello kit"}'
```

Create behavior through HTTP authoring, then run a turn against the authored
agent:

```bash
curl -s http://127.0.0.1:8787/agents \
  -H 'Content-Type: application/json' \
  -d '{"id":"agent_support","name":"Support"}'

curl -s http://127.0.0.1:8787/agents/agent_support/directives \
  -H 'Content-Type: application/json' \
  -d '{"name":"tone","condition":{"kind":"always"},"action":"Use a calm support tone."}'

curl -s http://127.0.0.1:8787/turn \
  -H 'Content-Type: application/json' \
  -d '{"agentId":"agent_support","message":"Can you help?"}'
```
