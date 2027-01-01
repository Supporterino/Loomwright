/**
 * The forge seam: commands talk to this interface and the `.factory/forge/<id>.json` store,
 * never to a provider's API. Only `github.ts` knows the GitHub REST client.
 */

export type ForgeChangeState = "open" | "merged" | "closed";

export interface ForgeChangeRef {
  readonly repo: string;
  readonly number: number;
  readonly url: string;
  readonly state: ForgeChangeState;
  readonly draft?: boolean;
  /**
   * Set on an existing change returned by `openChange` when its title or description differs
   * from the requested ones; publish then calls `updateDescription`. Omit when not checked.
   */
  readonly descriptionChanged?: boolean;
}

export interface ForgePushInput {
  readonly dir: string;
  readonly remote: string;
  readonly branch: string;
}

export interface ForgeChangeInput {
  readonly repo: string;
  readonly dir: string;
  readonly remote: string;
  readonly branch: string;
  readonly base: string;
  readonly title: string;
  readonly body: string;
  readonly draft: boolean;
  readonly labels: readonly string[];
  readonly reviewers: readonly string[];
}

export interface ForgeChangeStateInput {
  readonly repo: string;
  readonly dir: string;
  readonly remote: string;
  readonly number: number;
}

export interface ForgeDescriptionInput {
  readonly repo: string;
  readonly dir: string;
  readonly remote: string;
  readonly number: number;
  readonly title: string;
  readonly body: string;
}

export interface ForgeMergedSinceInput {
  readonly repo: string;
  readonly dir: string;
  readonly remote: string;
  readonly since: string;
}

export interface ForgeProvider {
  /** Pushes `branch` to `remote` with a plain `git push` (no bypass flags, no token). */
  pushBranch(input: ForgePushInput): Promise<void>;
  /**
   * Creates one pull/merge request for `branch`, or returns the existing one. For an existing
   * change, set `descriptionChanged` when its title or description differs from `input`.
   */
  openChange(input: ForgeChangeInput): Promise<ForgeChangeRef>;
  /** Reads the state of one stored pull/merge request. */
  getChangeState(input: ForgeChangeStateInput): Promise<ForgeChangeState>;
  /** Updates an existing pull/merge request's title and description. */
  updateDescription(input: ForgeDescriptionInput): Promise<void>;
  /** Lists changes merged at or after `since` (ISO timestamp). */
  listMergedSince(input: ForgeMergedSinceInput): Promise<ForgeChangeRef[]>;
}
