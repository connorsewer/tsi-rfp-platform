---
name: tdd
description: Test-driven development. Use when building a feature or fixing a bug test-first, when a work order lists tests or guards to write, or when someone mentions "red-green-refactor", seam tests or integration tests.
---

# Test-Driven Development

Adapted for this repo from Matt Pocock's skills (MIT, https://github.com/mattpocock/skills; see LICENSE).

TDD is the red → green loop. This skill is the reference that makes that loop produce tests worth keeping: what a good test is, where tests go, the anti-patterns, and the rules of the loop. Every section applies on every cycle. Consult them before and during the loop, not after.

When exploring the codebase, read `docs/GLOSSARY.md` so that test names and interface vocabulary match the project's words. Respect the decisions in `docs/DECISIONS.md` for the area you're touching.

## What a good test is

Tests verify behaviour through public interfaces, not implementation details. The code can change entirely and the tests shouldn't need to. A good test reads like a specification: "a closed RFP refuses a plan edit" tells you exactly what capability exists, and it survives refactors because it doesn't care about internal structure.

See [tests.md](tests.md) for examples and [mocking.md](mocking.md) for what to mock here.

## Seams: where tests go

A **seam** is the public boundary you test at: the interface where you observe behaviour without reaching inside. Tests live at seams, never against internals. AGENTS.md's "A module is done" convention already asks for the self-check and passing tests (`npm test`, vitest).

**Test only at agreed seams.** Before writing a test, write down the seams under test, each with a one-line note on what it catches and what it misses. Where they are agreed depends on the work:
- A work order's **Tests** list counts as agreed. Work from it.
- Otherwise, put the seams in the PR description and carry on.
- Ask the person only when choosing a seam would change what ships.

You can't test everything. Agreeing the seams up front is how testing effort lands on the critical paths and the complex logic instead of every edge case.

When the shape of the interface is itself in question (how deep the module is, where the seam belongs, what the interface should expose), call the Skill tool with "codebase-design" for the vocabulary. It is a reference to consult, not a session to run.

## Anti-patterns

- **Implementation-coupled.** The test mocks internal collaborators, tests private functions, or verifies through a side channel (querying the database instead of using the interface). The tell: the test breaks when you refactor but behaviour hasn't changed.
- **Tautological.** The assertion recomputes the expected value the way the code does (`expect(add(a, b)).toBe(a + b)`, a snapshot derived by hand the same way, a constant asserted equal to itself). It passes by construction and can never disagree with the code. Expected values must come from an independent source of truth: a known-good literal, a worked example, the decision or work order.
- **Horizontal slicing.** Writing all the tests first, then all the implementation. Bulk tests verify *imagined* behaviour: they test the shape of things rather than what a person sees, they stop noticing real changes, and they commit to a test structure before you understand the implementation. Work in **vertical slices** instead: one test, then one implementation, then repeat. Each test is a **tracer bullet** that responds to what the last cycle taught you.

## Rules of the loop

- **Red before green.** Write the failing test first. Run it and see it fail for the reason you expect. Then write only enough code to pass it. Don't anticipate future tests or add speculative features.
- **One slice at a time.** One seam, one test, one minimal implementation per cycle.
- **Refactoring is not part of the loop.** It belongs to the review stage (the PR's review, or the `code-review` skill), not to the red → green cycle.
- **Guards are tests too.** A build rule (every action is defined, every page has a view, every page calls `showViewerTimes()`) is written as a failing test first, and it fails by name when someone breaks it later.
- **Run `npm test` before and after every change** (`docs/WORKFLOW.md`), plus `npm run typecheck` and `npm run lint` before you push.
