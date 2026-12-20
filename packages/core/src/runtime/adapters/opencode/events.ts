import { appendLog } from "../../../logs/log.ts";
import type { SessionActivity, Usage } from "../../types.ts";

export interface ServerMessage {
  readonly type: string;
  readonly outcome?: string;
  readonly content?: { type: string; text?: string }[];
  readonly error?: { message?: string };
}

/** The parts of an opencode SSE event this runtime reads (all optional; events vary by version). */
export interface ServerEvent {
  readonly type?: string;
  readonly data?: {
    readonly sessionID?: string;
    readonly id?: string;
    readonly assistantMessageID?: string;
    readonly name?: string;
    readonly input?: unknown;
    readonly action?: string;
    readonly resources?: string[];
    readonly model?: {
      readonly providerID?: string;
      readonly id?: string;
      readonly modelID?: string;
    };
    readonly tokens?: {
      readonly input?: number;
      readonly output?: number;
      readonly reasoning?: number;
      readonly cache?: { readonly read?: number; readonly write?: number };
    };
    readonly cost?: number;
    readonly error?: { readonly message?: string };
    readonly reason?: string;
  };
}

export interface SessionInfo {
  readonly outcome?: string;
  readonly cost?: number;
  readonly tokens?: {
    input?: number;
    output?: number;
    reasoning?: number;
    cache?: { read?: number; write?: number };
  };
}

export function usageOf(s: SessionInfo): Usage {
  return {
    input: s.tokens?.input ?? 0,
    output: s.tokens?.output ?? 0,
    reasoning: s.tokens?.reasoning ?? 0,
    cacheRead: s.tokens?.cache?.read ?? 0,
    cacheWrite: s.tokens?.cache?.write ?? 0,
    cost: s.cost ?? 0,
  };
}

export function minus(a: Usage, b: Usage): Usage {
  return {
    input: a.input - b.input,
    output: a.output - b.output,
    reasoning: a.reasoning - b.reasoning,
    cacheRead: a.cacheRead - b.cacheRead,
    cacheWrite: a.cacheWrite - b.cacheWrite,
    cost: a.cost - b.cost,
  };
}

const toolKey = (message: string, id: string): string => `${message}\0${id}`;

/** Per-step usage from `session.step.ended`; absent on older servers, so it is optional. */
function stepUsage(data: NonNullable<ServerEvent["data"]>): Usage | undefined {
  const tokens = data.tokens;
  if (tokens === undefined) return undefined;
  return {
    input: tokens.input ?? 0,
    output: tokens.output ?? 0,
    reasoning: tokens.reasoning ?? 0,
    cacheRead: tokens.cache?.read ?? 0,
    cacheWrite: tokens.cache?.write ?? 0,
    cost: data.cost ?? 0,
  };
}

/** Tool name cached from `session.tool.input.started`, when the event itself lacks it. */
function toolName(data: NonNullable<ServerEvent["data"]>, toolNames: Map<string, string>): string {
  if (typeof data.id === "string" && typeof data.assistantMessageID === "string") {
    const name = toolNames.get(toolKey(data.assistantMessageID, data.id));
    if (name !== undefined) return name;
  }
  return typeof data.name === "string" ? data.name : "tool";
}

/** The opencode event stream as display progress; unknown and foreign events are ignored. */
export function mapOpencodeEvent(
  event: ServerEvent,
  toolNames: Map<string, string>,
): SessionActivity | undefined {
  const data = event.data;
  if (data === undefined) return undefined;
  switch (event.type) {
    case "session.step.started": {
      const model = data.model;
      const name =
        model === undefined
          ? undefined
          : [model.providerID, model.id ?? model.modelID].filter((p) => p !== undefined).join("/");
      return { kind: "step-started", ...(name ? { model: name } : {}) };
    }
    case "session.tool.input.started": {
      if (
        typeof data.id === "string" &&
        typeof data.assistantMessageID === "string" &&
        typeof data.name === "string"
      ) {
        toolNames.set(toolKey(data.assistantMessageID, data.id), data.name);
      }
      return undefined;
    }
    case "session.tool.called":
      return {
        kind: "tool",
        tool: toolName(data, toolNames),
        ...(data.input === undefined ? {} : { input: data.input }),
      };
    case "session.tool.success":
    case "session.tool.failed": {
      const tool = toolName(data, toolNames);
      const error = data.error?.message;
      if (typeof data.id === "string" && typeof data.assistantMessageID === "string")
        toolNames.delete(toolKey(data.assistantMessageID, data.id));
      return {
        kind: "tool-done",
        tool,
        status: event.type === "session.tool.failed" ? "failed" : "ok",
        ...(typeof error === "string" ? { error } : {}),
      };
    }
    case "session.step.ended": {
      const usage = stepUsage(data);
      return usage === undefined ? undefined : { kind: "step-done", usage };
    }
    case "session.retry.scheduled": {
      const reason = data.error?.message ?? data.reason;
      return { kind: "retry", ...(typeof reason === "string" ? { reason } : {}) };
    }
    default:
      return undefined;
  }
}

export interface PermissionReplyApi {
  request(method: string, path: string, body?: unknown): Promise<{ readonly status: number }>;
}

/** Rejects one permission prompt so a headless turn never waits on it. */
export async function rejectOpencodePermission(
  root: string,
  changeId: string,
  sessionID: string,
  event: ServerEvent,
  api: PermissionReplyApi,
): Promise<void> {
  if (event.type !== "permission.asked" || !event.data?.id || !sessionID) return;
  const { id } = event.data;
  appendLog(root, changeId, {
    kind: "permission-rejected",
    session: sessionID,
    action: event.data.action,
    resources: event.data.resources,
  });
  const reply = await api.request("POST", `/api/session/${sessionID}/permission/${id}/reply`, {
    decision: "reject",
  });
  if (reply.status >= 400) await api.request("POST", `/api/session/${sessionID}/interrupt`);
}
