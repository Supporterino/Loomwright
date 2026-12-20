import type { Handoff } from "../handoff/schema.ts";
import type { AgentRole } from "../policy/permissions.ts";
import type { SessionContext } from "../policy/scope.ts";

/**
 * The seam between the pipeline and the agent runtime (ADR-0009). The real implementation
 * drives a private `opencode serve`; tests use a scripted one.
 */

export interface Usage {
  readonly input: number;
  readonly output: number;
  readonly reasoning: number;
  readonly cacheRead: number;
  readonly cacheWrite: number;
  readonly cost: number;
}

export const ZERO_USAGE: Usage = {
  input: 0,
  output: 0,
  reasoning: 0,
  cacheRead: 0,
  cacheWrite: 0,
  cost: 0,
};

export function addUsage(a: Usage, b: Usage): Usage {
  return {
    input: a.input + b.input,
    output: a.output + b.output,
    reasoning: a.reasoning + b.reasoning,
    cacheRead: a.cacheRead + b.cacheRead,
    cacheWrite: a.cacheWrite + b.cacheWrite,
    cost: a.cost + b.cost,
  };
}

/**
 * Live progress inside one agent session (opencode's event stream). It is display-only: the
 * pipeline never depends on it, and a runtime without an event stream simply emits none.
 */
export type SessionActivity =
  | { readonly kind: "step-started"; readonly model?: string }
  | { readonly kind: "tool"; readonly tool: string; readonly input?: unknown }
  | {
      readonly kind: "tool-done";
      readonly tool: string;
      readonly status: "ok" | "failed";
      readonly error?: string;
    }
  | { readonly kind: "step-done"; readonly usage: Usage }
  | { readonly kind: "retry"; readonly reason?: string };

/** Neutral automation feature flags; orchestration checks them before opening a session. */
export interface Capabilities {
  readonly mcp: boolean;
  readonly skills: boolean;
  readonly webSearch: boolean;
  readonly variants: boolean;
  readonly structuredHandoff: boolean;
}

/** Whether a runtime can run, plus its version or the problem and fix when it cannot. */
export type Availability =
  | { readonly ok: true; readonly version?: string }
  | {
      readonly ok: false;
      readonly problem: string;
      readonly fix: string;
      readonly version?: string;
    };

/** One stored credential, without the key, token or secret metadata values. */
export interface CredentialSummary {
  readonly provider: string;
  readonly label: string;
  readonly active: boolean;
}

export type CredentialListing =
  | { readonly ok: true; readonly credentials: readonly CredentialSummary[] }
  | { readonly ok: false; readonly problem: string };

export type ModelListing =
  | { readonly ok: true; readonly models: readonly string[]; readonly warning?: string }
  | { readonly ok: false; readonly problem: string; readonly warning?: string };

/** Normalised turn failure classes; the error text stays readable for retry logic. */
export type FailureKind =
  | "rate-limit"
  | "timeout"
  | "provider"
  | "interrupted"
  | "protocol"
  | "unknown";

/** Asks one free-text question; `undefined` means nobody can answer (no TTY) or the user stopped. */
export type Ask = (
  question: string,
  initial?: string,
  signal?: AbortSignal,
) => Promise<string | undefined>;

/** Tool permission in the neutral allow/deny form (last matching rule wins). */
export interface PermissionGrant {
  readonly action: string;
  readonly resource: string;
  readonly effect: "allow" | "deny";
}

export interface SessionSpec {
  /** opencode agent id, e.g. "implementer-backend". */
  readonly agent: string;
  /** "provider/model#variant" from the config (the agent's frontmatter model is not applied by opencode). */
  readonly model: string;
  /** Plugin context; `sessionId` is filled in by the runtime. */
  readonly context: Omit<SessionContext, "sessionId">;
  readonly title: string;
  /** Progress for the terminal. Callbacks must be cheap and must not throw. */
  readonly onActivity?: (activity: SessionActivity) => void;
  /** Role whose permission set applies to the session. */
  readonly role?: AgentRole;
  /** Working directory for the session; defaults to `context.directory`. */
  readonly workingDir?: string;
  /** Tool permissions granted to the session. */
  readonly permissions?: readonly PermissionGrant[];
  /** Skill ids the agent loads first. */
  readonly skills?: readonly string[];
  /** MCP tool grants (patterns). */
  readonly mcpGrants?: readonly string[];
  /** Wall-clock limit for one turn. */
  readonly timeoutMs?: number;
}

export interface Turn {
  /** Text of the final assistant message. */
  readonly text: string;
  readonly outcome: "succeeded" | "failed" | "interrupted";
  readonly error?: string;
  /** Usage of this turn only. */
  readonly usage: Usage;
  /** Classification of a failed or interrupted turn. */
  readonly failureKind?: FailureKind;
  /** Validated handoff returned directly by a runtime with structured handoff support. */
  readonly handoff?: Handoff;
}

export interface AgentSession {
  readonly id: string;
  /** Provider id parsed by the adapter; orchestration uses it for rate-limit grouping. */
  readonly provider: string;
  /** Sends a message and waits until the agent is idle. */
  prompt(text: string, signal?: AbortSignal): Promise<Turn>;
  /** Interrupts a running turn; a no-op when the session is idle. */
  cancel(): void;
}

export interface AgentRuntime {
  /** Runtime kind, e.g. "opencode" or "stub". */
  readonly kind: string;
  readonly capabilities: Capabilities;
  /** Starts the runtime (e.g. the private server); idempotent. */
  start(): Promise<void>;
  /** Stops the runtime; idempotent. */
  stop(): Promise<void>;
  /** Alias of `stop` kept for existing callers. */
  close(): Promise<void>;
  /** Checks whether the runtime can run, without starting its server. */
  checkAvailability(): Promise<Availability>;
  open(spec: SessionSpec): Promise<AgentSession>;
  /** Available model ids, or why they could not be listed. */
  listModels(): Promise<ModelListing>;
  /** Stored credential summaries, or why they could not be read. */
  listCredentials(): Promise<CredentialListing>;
  ask(question: string, initial?: string, signal?: AbortSignal): Promise<string | undefined>;
}

/** Shared by failure classification and retry backoff so both agree on rate-limit errors. */
export const RATE_LIMITED = /\b(429|rate.?limit(ed)?|overloaded|too many requests|529)\b/i;

/** Classifies a turn failure without changing the existing error text retry logic reads. */
export function classifyFailure(
  error: string | undefined,
  outcome: Turn["outcome"] = "failed",
): FailureKind | undefined {
  if (outcome === "succeeded") return undefined;
  const text = error ?? "";
  if (RATE_LIMITED.test(text)) return "rate-limit";
  if (/turn timed out|\btimed out\b|\btimeout\b/i.test(text)) return "timeout";
  if (outcome === "interrupted") return "interrupted";
  if (/\b(provider|authentication|unauthorized|forbidden|api key|credential)\b/i.test(text))
    return "provider";
  if (/\b(protocol|malformed|invalid (?:json|event|response))\b/i.test(text)) return "protocol";
  return "unknown";
}
