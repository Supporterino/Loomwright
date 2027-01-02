# Design: add-finding-fix-touches

## Context

Review and test-gap fix tasks take their `touches` from `findingTouches`, which currently reads
only each finding's `file` (ADR-0068). A finding that names one location but whose fix also
changes a caller, shared type, docs page or generated bundle makes the implementer stop
`blocked`; the operator then has to run `loomwright retry <id> --task <n> --add-touch <glob>`.
Reviewers and testers already know the fix plan when they write the finding, so the finding
itself should carry the extra paths.

## Decisions

1. **Optional handoff field.** Add `touches: z.array(z.string()).optional()` to `Finding` in
   `packages/core/src/handoff/schema.ts`. `z.strictObject` stays, so unknown fields still fail
   and findings without `touches` keep parsing. The rendered
   `.opencode/schemas/handoff.schema.json` follows from `handoffJsonSchema()`. *Rejected:*
   requiring the field (breaks existing handoffs and agents) and path validation inside zod
   (non-string rejection is schema work, path usability is filtered by `findingTouches` like
   `file`, so agents get the same lenient handoff parsing as before).

2. **Helper union and order.** `findingTouches(findings)` keeps its signature and iterates the
   findings: for each finding it adds the usable `file` first, then each usable entry of
   `touches` in listed order, skipping duplicates across all findings. `usableTouch` keeps the
   existing four rules: non-empty, no leading `/`, no backslash, no `..` segment — the same
   rules as `retry --add-touch`. The result falls back to `["**"]` only when no finding
   supplies a usable `file` or `touches` entry. *Rejected:* replacing `file` with `touches`
   (old findings have no `touches` and `file` stays the primary location), a second helper
   (all callers already use `findingTouches`), and throwing on bad entries (would turn an
   agent slip into a failed review).

3. **Primary location stays `file`.** `file` still drives the task title, finding pack
   location, commit subject and spec-path classification (`isSpecPath`); `touches` only
   broadens edit scope. Protected and spec paths are not special-cased or expanded: usable
   paths stay literal, and the existing scope policy and DAG validation still refuse them.
   *Rejected:* classifying findings as spec findings by any entry in `touches`, and widening
   protected paths to `["**"]`.

4. **Callers unchanged.** `finish.ts::review` and `implement.ts::#testGaps` already pass the
   finding or group to `findingTouches`; `findingTouches(group)` now unions each group
   member's `file` and `touches`. `contract-fix` tasks and `contractReviewPrompt` stay as they
   are (out of scope). The scheduler, `touchesOverlap`, `globsOverlap`, edit-scope and
   protected/spec path handling are untouched; `["**"]` still overlaps every other touch.

5. **Prompt and template wording.** `reviewPrompt` and `testerPrompt` tell agents to set a
   finding's `touches` to every additional repo-relative file or glob the fix must edit
   beyond `file`, including docs and generated files required by project instructions.
   `findingPack` prints the finding's `touches` when present. The same rule and the optional
   handoff field go into `templates/agents/reviewer.md`, `templates/agents/tester.md` and
   `templates/agents/shared/handoff.md`. Templates stay far below the 150-line cap. The
   rendered `.opencode/**` files are protected and not edited here.

6. **Documentation and records.** Update the existing ADR-0068 (the request allows updating
   it rather than adding a new ADR) to record the optional field and the combined helper,
   removing the now-inaccurate "no schema change" line while keeping "no run-state, event,
   config or contract schema change". Update the ADR-0019 review bullet, extend
   `test/docs.test.ts` to assert the ADR terms, and add a minor changeset
   `.changeset/finding-fix-touches.md`. *Rejected:* adding ADR-0071, since this refines ADR-0068
   rather than replacing its rule.

## Contract changes

No configured contracts change. The agent handoff JSON schema gains one optional property on
findings; existing handoffs and stored findings remain valid. No config key, CLI flag, event,
run-state schema or migration changes.

## Risks

- Agents may over-declare `touches`, which widens edit scope and may make independent fixes
  serialise through `touchesOverlap`; under-declaring still stops `blocked` and keeps
  `retry --add-touch` as the escape hatch.
- Existing findings and runs lack `touches` and behave exactly as before; no migration is
  needed.
- The rendered `.opencode/schemas/handoff.schema.json` and agent docs change only after
  `bun run build` and `loomwright update` on the base branch after landing; they must not be
  hand-edited in this change.
- Template additions must respect the 150-line test limit; existing render tests cover it.
- Unusable or protected paths in `touches` are filtered by the same rules as `file` and are
  never expanded to broader globs; no scheduler or scope tests should change.
