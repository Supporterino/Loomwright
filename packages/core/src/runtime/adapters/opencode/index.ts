import { opencodeRequirement } from "../../../opencode-features.ts";
import type { RuntimeAdapterDescriptor } from "../../registry.ts";
import { checkOpencodeAvailability } from "./probe.ts";
import { OpencodeRuntime } from "./runtime.ts";

export {
  type CredentialApi,
  type CredentialSyncSummary,
  type CredentialValue,
  credentialExportEnv,
  credentialProviders,
  parseCredentialExport,
  readStoredCredentials,
  type StoredCredential,
  scopeCredentials,
  syncCredentials,
} from "./auth.ts";
export { freePort, providersOf, serverEnv } from "./env.ts";
export {
  mapOpencodeEvent,
  minus,
  type PermissionReplyApi,
  rejectOpencodePermission,
  type ServerEvent,
  type ServerMessage,
  type SessionInfo,
  usageOf,
} from "./events.ts";
export { splitModel } from "./model.ts";
export { checkOpencodeAvailability, listOpencodeCredentials, listOpencodeModels } from "./probe.ts";
export { OpencodeRuntime, type OpencodeRuntimeOptions } from "./runtime.ts";

/** Registry entry for the private `opencode serve` runtime. */
export const opencodeAdapter: RuntimeAdapterDescriptor = {
  kind: "opencode",
  create: (options) => new OpencodeRuntime(options),
  checkAvailability: (options) => checkOpencodeAvailability(options.root, options.config),
  requirement: (config) => opencodeRequirement(config),
};
