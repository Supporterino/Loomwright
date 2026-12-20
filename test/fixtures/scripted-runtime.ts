import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type { Handoff } from "@loomwright/core/handoff/schema";
import {
  type AgentRuntime,
  type AgentSession,
  type Ask,
  type Availability,
  type Capabilities,
  type CredentialListing,
  type CredentialSummary,
  classifyFailure,
  type ModelListing,
  type SessionActivity,
  type SessionSpec,
  type Turn,
} from "@loomwright/core/runtime/types";

/**
 * A scripted agent runtime (ADR-0009): each prompt calls the script, which may edit files in
 * the session directory and returns a handoff. No opencode, no model.
 */

export interface ScriptCall {
  readonly sessionId: string;
  readonly agent: string;
  readonly spec: SessionSpec;
  readonly directory: string;
  readonly prompt: string;
  /** 1-based turn number within the session. */
  readonly turn: number;
}

export interface ScriptStep {
  /** Paths relative to the session directory; null deletes. */
  readonly edits?: Readonly<Record<string, string | null>>;
  readonly handoff?: Partial<Handoff>;
  /** Raw reply text instead of a handoff (to test repairs). */
  readonly text?: string;
  readonly outcome?: Turn["outcome"];
  readonly error?: string;
  readonly delayMs?: number;
  /** Activities the runtime would stream while the turn runs (progress tests). */
  readonly activity?: SessionActivity | readonly SessionActivity[];
}

export type Script = (call: ScriptCall) => ScriptStep | Promise<ScriptStep>;

export const USAGE_PER_TURN = {
  input: 1000,
  output: 100,
  reasoning: 0,
  cacheRead: 600,
  cacheWrite: 200,
  cost: 0.01,
} as const;

const DEFAULT_CAPABILITIES: Capabilities = {
  mcp: true,
  skills: true,
  webSearch: true,
  variants: true,
  structuredHandoff: false,
};

export interface StubRuntimeOptions {
  readonly capabilities?: Partial<Capabilities>;
  /** Answers clarification questions; `undefined` when not provided. */
  readonly ask?: Ask;
  readonly models?: readonly string[];
  readonly credentials?: readonly CredentialSummary[];
  /** Adapter-owned model-id parsing for tests (default: text before the first "/"). */
  readonly providerFor?: (model: string) => string;
}

function abortableDelay(ms: number, signal: AbortSignal): Promise<boolean> {
  return new Promise((resolve) => {
    if (signal.aborted) return resolve(false);
    const onAbort = (): void => {
      clearTimeout(timer);
      resolve(false);
    };
    const timer = setTimeout(() => {
      signal.removeEventListener("abort", onAbort);
      resolve(true);
    }, ms);
    signal.addEventListener("abort", onAbort, { once: true });
  });
}

const interruptedTurn = (): Turn => ({
  text: "",
  outcome: "interrupted",
  usage: { ...USAGE_PER_TURN },
  failureKind: "interrupted",
});

const timedOutTurn = (): Turn => ({
  text: "",
  outcome: "interrupted",
  usage: { ...USAGE_PER_TURN },
  failureKind: "timeout",
  error: "turn timed out",
});

function defaultProvider(model: string): string {
  const slash = model.indexOf("/");
  return slash < 0 ? model : model.slice(0, slash);
}

export class StubRuntime implements AgentRuntime {
  readonly calls: ScriptCall[] = [];
  running = 0;
  maxRunning = 0;
  /** Max concurrent sessions per agent-name prefix (e.g. "implementer"). */
  readonly maxByAgent = new Map<string, number>();
  readonly #runningByAgent = new Map<string, number>();
  readonly kind = "stub";
  readonly capabilities: Capabilities;
  readonly #askHook: Ask | undefined;
  readonly #models: readonly string[];
  readonly #credentials: readonly CredentialSummary[];
  readonly #providerFor: (model: string) => string;
  #next = 0;
  closed = false;
  started = false;

  constructor(
    readonly script: Script,
    options: StubRuntimeOptions = {},
  ) {
    this.capabilities = { ...DEFAULT_CAPABILITIES, ...options.capabilities };
    this.#askHook = options.ask;
    this.#models = options.models ?? [];
    this.#credentials = options.credentials ?? [];
    this.#providerFor = options.providerFor ?? defaultProvider;
  }

  async start(): Promise<void> {
    this.started = true;
  }

  async stop(): Promise<void> {
    this.closed = true;
  }

  async close(): Promise<void> {
    await this.stop();
  }

  async checkAvailability(): Promise<Availability> {
    return { ok: true };
  }

  async listModels(): Promise<ModelListing> {
    return { ok: true, models: this.#models };
  }

  async listCredentials(): Promise<CredentialListing> {
    return { ok: true, credentials: this.#credentials };
  }

  async ask(question: string, initial?: string, signal?: AbortSignal): Promise<string | undefined> {
    return this.#askHook?.(question, initial, signal);
  }

  async open(spec: SessionSpec): Promise<AgentSession> {
    const sessionId = `ses_test_${++this.#next}`;
    let turn = 0;
    let active: AbortController | undefined;
    return {
      id: sessionId,
      provider: this.#providerFor(spec.model),
      cancel: () => {
        active?.abort();
      },
      prompt: async (prompt, signal) => {
        turn++;
        const cancel = new AbortController();
        active = cancel;
        const timeout =
          spec.timeoutMs === undefined ? undefined : AbortSignal.timeout(spec.timeoutMs);
        const stop = AbortSignal.any([
          cancel.signal,
          ...(signal === undefined ? [] : [signal]),
          ...(timeout === undefined ? [] : [timeout]),
        ]);
        const call: ScriptCall = {
          sessionId,
          agent: spec.agent,
          spec,
          directory: spec.context.directory,
          prompt,
          turn,
        };
        this.calls.push(call);
        const kind = spec.agent.split("-")[0] ?? spec.agent;
        this.running++;
        this.#runningByAgent.set(kind, (this.#runningByAgent.get(kind) ?? 0) + 1);
        this.maxRunning = Math.max(this.maxRunning, this.running);
        this.maxByAgent.set(
          kind,
          Math.max(this.maxByAgent.get(kind) ?? 0, this.#runningByAgent.get(kind) ?? 0),
        );
        try {
          const step = await this.script(call);
          if (stop.aborted) return timeout?.aborted ? timedOutTurn() : interruptedTurn();
          if (step.delayMs) {
            const finished = await abortableDelay(step.delayMs, stop);
            if (!finished) return timeout?.aborted ? timedOutTurn() : interruptedTurn();
          }
          const activities =
            step.activity === undefined
              ? []
              : Array.isArray(step.activity)
                ? step.activity
                : [step.activity];
          for (const activity of activities) spec.onActivity?.(activity as SessionActivity);
          for (const [rel, content] of Object.entries(step.edits ?? {})) {
            const abs = join(spec.context.directory, rel);
            if (content === null) rmSync(abs, { force: true });
            else {
              mkdirSync(dirname(abs), { recursive: true });
              writeFileSync(abs, content);
            }
          }
          const handoff: Handoff = {
            status: "done",
            task: "x",
            filesChanged: Object.keys(step.edits ?? {}),
            decisions: [],
            risks: [],
            openQuestions: [],
            ...step.handoff,
          };
          const text =
            step.text ??
            (this.capabilities.structuredHandoff
              ? "Done."
              : `Done.\n\`\`\`json\n${JSON.stringify(handoff)}\n\`\`\``);
          const outcome = step.outcome ?? "succeeded";
          const failureKind =
            outcome === "succeeded" ? undefined : classifyFailure(step.error, outcome);
          return {
            text,
            outcome,
            usage: { ...USAGE_PER_TURN },
            ...(step.error ? { error: step.error } : {}),
            ...(failureKind === undefined ? {} : { failureKind }),
            ...(this.capabilities.structuredHandoff && step.text === undefined ? { handoff } : {}),
          };
        } finally {
          if (active === cancel) active = undefined;
          this.running--;
          this.#runningByAgent.set(kind, (this.#runningByAgent.get(kind) ?? 1) - 1);
        }
      },
    };
  }
}

export { StubRuntime as ScriptedRuntime };
