import type { SandboxBackend } from "./sandbox.ts";

/** Backend id (`macos`, `bubblewrap`, `docker`, `podman`) or the `seatbelt` env token. */
export type DenialBackend = SandboxBackend["id"] | "seatbelt";

const SEATBELT_SIGNATURES = ["Operation not permitted"] as const;
const CONTAINER_SIGNATURES = [
  "Operation not permitted",
  "Permission denied",
  "Read-only file system",
] as const;

function denialSignatures(backend: DenialBackend): readonly string[] {
  switch (backend) {
    case "macos":
    case "seatbelt":
      return SEATBELT_SIGNATURES;
    case "bubblewrap":
    case "docker":
    case "podman":
      return CONTAINER_SIGNATURES;
    default: {
      const unhandled: never = backend;
      throw new Error(`unhandled sandbox backend: ${String(unhandled)}`);
    }
  }
}

/**
 * One-line guidance when gate output matches the backend's sandbox denial signature;
 * `undefined` for unrelated output.
 */
export function sandboxDenialHint(text: string, backend: DenialBackend): string | undefined {
  const matched = denialSignatures(backend).find((signature) => text.includes(signature));
  if (matched === undefined) return undefined;
  return (
    `hint: "${matched}" looks like a sandbox denial; see the \`Operation not permitted\` row ` +
    "in docs/guide/troubleshooting.md (security.sandbox, security.network; ADR-0065)"
  );
}
