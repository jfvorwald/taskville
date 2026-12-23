# Tickets for the living miniature

[Owner decisions](https://github.com/jfvorwald/taskville/issues/566) · [Design](docs/superpowers/specs/2026-12-23-living-miniature-design.md) · [Tests and owned files](docs/superpowers/plans/2026-12-23-living-miniature.md)

The lead records each accepted base and result. A blocked ticket gets its main starting commit only after all listed dependencies merge. The test writer owns the failing regression, the implementer owns the smallest source change, and independent reviewers verify code and evidence. Each task also requires its report, checks and pre-merge review. The study stays on its own branch.

| ID | Title | State | Owner | After | Start | Done when |
| --- | --- | --- | --- | --- | --- | --- |
| M11.01 | [Replay fixture](https://github.com/jfvorwald/taskville/issues/564) | done | lead | None | 2b612f9f | Four fixture tests and merged #569 at ed3cb208 |
| M11.02 | [City and character studies](https://github.com/jfvorwald/taskville/issues/565) | done | lead | 01 | ed3cb208 | 55 reference frames and 17 robot checks on 8599f772, G9 answer recorded |
| M11.03 | [Design and contracts](https://github.com/jfvorwald/taskville/issues/570) | review | lead | 02, G9 | ed3cb208 | Section comparison, independent design review, ordered tickets, green review and merge |
| M11.04 | [Declare viewer capabilities before wiring the city](https://github.com/jfvorwald/taskville/issues/572) | blocked | lead | 03 | Pending | `pnpm exec vitest run apps/web/test/data/capabilities.test.ts` passes |
| M11.05 | [Resolve one permission once after a delayed Claude notice](https://github.com/jfvorwald/taskville/issues/573) | blocked | lead | 04 | Pending | `pnpm exec vitest run packages/domain/test/attention/delayed-notice.test.ts` passes |
| M11.06 | [Retire closed sessions and count only observed work](https://github.com/jfvorwald/taskville/issues/574) | blocked | lead | 05 | Pending | `pnpm exec vitest run packages/domain/test/attention/presence.test.ts` passes |
| M11.07 | [Warn about silent main sessions without inventing connections](https://github.com/jfvorwald/taskville/issues/575) | blocked | lead | 06 | Pending | `pnpm exec vitest run packages/domain/test/attention/main-silence.test.ts` passes |
| M11.08 | [Verify questions and plans before offering permission answers](https://github.com/jfvorwald/taskville/issues/576) | blocked | lead | 04 | Pending | `pnpm exec vitest run apps/engine/test/bridge/interactive-tools.test.ts` passes |
| M11.09 | [Protect prompt and title text before either shim can spool it](https://github.com/jfvorwald/taskville/issues/577) | blocked | lead | 04 | Pending | `pnpm exec vitest run apps/cli/test/shim/context.test.ts` passes |
| M11.10 | [Retain local masked prompt context and an optional named title](https://github.com/jfvorwald/taskville/issues/578) | blocked | lead | 07, 09, 11 | Pending | `pnpm exec vitest run packages/domain/test/reducer/local-context.test.ts` passes |
| M11.11 | [Carry all live projects on one bounded connection](https://github.com/jfvorwald/taskville/issues/579) | blocked | lead | 04 | Pending | `pnpm exec vitest run apps/engine/test/stream/city.test.ts` passes |
| M11.12 | [Compose project snapshots and recent events by scoped identity](https://github.com/jfvorwald/taskville/issues/580) | blocked | lead | 06, 07, 10, 11 | Pending | `pnpm exec vitest run apps/web/test/data/citySync.test.ts` passes |
| M11.13 | [Preserve possibly and unknown in labels and the list](https://github.com/jfvorwald/taskville/issues/584) | blocked | lead | 12, 16 | Pending | `pnpm exec vitest run apps/web/test/data/describe.test.ts` passes |
| M11.14 | [Shape A’s six named landmarks and door slots in all themes](https://github.com/jfvorwald/taskville/issues/581) | blocked | lead | 04 | Pending | `pnpm exec vitest run apps/web/test/city/layout/miniature.test.ts` passes |
| M11.15 | [Animate Courier and Pip with clear project and request signals](https://github.com/jfvorwald/taskville/issues/582) | blocked | lead | 14 | Pending | `pnpm exec vitest run apps/web/test/city/agents/robots.test.ts` passes |
| M11.16 | [Reserve slots and explain motion without following the agent](https://github.com/jfvorwald/taskville/issues/583) | blocked | lead | 12, 15 | Pending | `pnpm exec vitest run apps/web/test/city/movement/route-reason.test.ts` passes |
| M11.17 | [Make live requests truthful and review the exact input before action](https://github.com/jfvorwald/taskville/issues/585) | blocked | lead | 08, 13 | Pending | `pnpm --filter @taskville/web run test:browser src/overlays/action-card/ScopedDecision.browser.test.tsx` passes |
| M11.18 | [Place readable labels, decisions and the latest change at each size](https://github.com/jfvorwald/taskville/issues/586) | blocked | lead | 13, 16, 17 | Pending | `pnpm --filter @taskville/web run test:browser src/overlays/miniature/Layout.browser.test.tsx` passes |
| M11.19 | [Connect the paired client, inspector and read-only history to the city](https://github.com/jfvorwald/taskville/issues/587) | blocked | lead | 18 | Pending | `pnpm --filter @taskville/web run test:browser src/wiring/LivingMiniature.browser.test.tsx` passes |
| M11.20 | [Prove the running client against the selected study](https://github.com/jfvorwald/taskville/issues/588) | blocked | lead | 19 | Pending | `VITE_TV_TEST_HOOKS=1 pnpm --filter @taskville/web exec vite build && pnpm --filter @taskville/web exec playwright test -c ../../tests/e2e/web/playwright.config.ts miniature.spec.ts` passes |
