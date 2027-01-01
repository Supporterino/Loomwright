import { createGitHubProvider } from "./github.ts";
import { setDefaultForgeProvider } from "./publish.ts";

export type { ForgeAuthMode } from "./auth.ts";
export {
  type ForgeFooter,
  forgeFooter,
  parseFooter,
  parseForgeFooter,
  prBody,
  prTitle,
} from "./body.ts";
export {
  createGitHubProvider,
  DEFAULT_GITHUB_API_URL,
  type GitHubProviderOptions,
  type GitHubTransport,
} from "./github.ts";
export { orderRepoList, orderRepos } from "./order.ts";
export type {
  ForgeChangeInput,
  ForgeChangeRef,
  ForgeChangeState,
  ForgeChangeStateInput,
  ForgeDescriptionInput,
  ForgeMergedSinceInput,
  ForgeProvider,
  ForgePushInput,
} from "./provider.ts";
export {
  defaultForgeProvider,
  type ForgeProviderOptions,
  type ForgeTransport,
  type PublishAction,
  type PublishOptions,
  type PublishOutcome,
  type PublishRepoResult,
  publishForge,
} from "./publish.ts";
export { type GitHubRemote, parseGitHubRemote, remoteUrl } from "./remote.ts";
export {
  FORGE_STATE_VERSION,
  type ForgeRepoState,
  type ForgeState,
  forgeStateFile,
  loadForgeState,
  saveForgeState,
} from "./state.ts";

setDefaultForgeProvider((config, options) =>
  createGitHubProvider({
    auth: config.forge.auth ?? "gh-cli",
    ...(options.baseUrl === undefined ? {} : { baseUrl: options.baseUrl }),
    ...(options.transport === undefined ? {} : { transport: options.transport }),
    ...(options.token === undefined ? {} : { token: options.token }),
    ...(options.env === undefined ? {} : { env: options.env }),
    ...(options.ghBin === undefined ? {} : { ghBin: options.ghBin }),
    ...(options.exec === undefined ? {} : { exec: options.exec }),
  }),
);
