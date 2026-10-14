---
name: to-tickets
description: Break a plan, work order, design or the current conversation into tracer-bullet tickets, each declaring its blocking edges, written as files beside the work order.
disable-model-invocation: true
---

# To Tickets

Adapted for this repo from Matt Pocock's skills (MIT, https://github.com/mattpocock/skills; see LICENSE).

Break a plan, work order, design or conversation into a set of **tickets**. Each ticket is a tracer-bullet vertical slice, and each declares the tickets that **block** it.

This repo tracks work in work orders (`docs/work-orders/WO-<feature>.md`), not an issue tracker. Tickets are files beside the work order.

## Process

### 1. Gather context

Work from what is already in the conversation. When given a reference (a work order, a design page, a decision), read all of it.

### 2. Explore the codebase

If you haven't already, explore the code to understand where it stands today. Ticket titles and descriptions use the words in `docs/GLOSSARY.md`, and respect the decisions in `docs/DECISIONS.md`.

Look for chances to prefactor, so that the change becomes easy: "make the change easy, then make the easy change."

### 3. Draft vertical slices

Break the work into **tracer bullet** tickets.

<vertical-slice-rules>

- Each slice cuts a narrow but COMPLETE path through every layer it needs (schema, lib, action, page, tests). It is vertical, NOT a horizontal slice of one layer.
- A completed slice can be shown or verified on its own.
- Each slice fits in a single fresh context window, and in one PR.
- Any prefactoring comes first.

</vertical-slice-rules>

Give each ticket its **blocking edges**: the other tickets that must be done before it can start. A ticket with no blockers can start immediately.

**Wide refactors are the exception to vertical slicing.** A wide refactor is one mechanical change, such as retyping a shared symbol or moving every server action onto one definition, whose **blast radius** fans across the codebase. A single edit breaks many call sites at once, so no vertical slice can land green. Don't force it into a tracer bullet. Sequence it as **expand, migrate, contract**:
- **Expand:** add the new form beside the old, so nothing breaks.
- **Migrate:** move the call sites over in batches sized by blast radius (per area, per directory). Each batch is its own ticket, blocked by the expand, and CI stays green batch to batch because the old form still exists. A guard with a baseline that may only shrink keeps the batches honest.
- **Contract:** delete the old form once no caller remains, in a ticket blocked by every migrate batch.

**This repo's sequencing rules apply to every ticket:**
- Name every hotspot file a ticket touches (AGENTS.md's shared contracts, `docs/DECISIONS.md`, `AGENTS.md`, and the hotspot list in `docs/WORKFLOW.md`). The coordinator sequences tickets that touch the same hotspot, and the second one to merge brings `main` in.
- A ticket may need at most one migration. Its number comes from the coordinator, and so does any decision number.
- A ticket that changes live data says so. Connor runs those changes.

### 4. Check the breakdown

Present the proposed breakdown as a numbered list. For each ticket, show:

- **Title**: a short descriptive name
- **Blocked by**: which other tickets, if any, must be done first
- **What it delivers**: the behaviour this ticket makes work, end to end

Then decide:
- When the granularity, the order or the blocking edges change what ships when, ask the person, once, in their thread.
- Otherwise write the tickets, and say in the thread that you did.

### 5. Write the tickets

Write one file per ticket under `docs/work-orders/<feature>/<NN>-<slug>.md`, numbered from `01` in dependency order, blockers first. Each file's "Blocked by" lists the numbers and titles it depends on. Use the template below: one ticket per file, never one combined file. Add a `## Tickets` list to the work order that links each file.

Work the **frontier**: any ticket whose blockers are all done. For a purely linear chain that means top to bottom.

<ticket-template>

# <NN>: <Ticket title>

**What to build:** the behaviour this ticket makes work, end to end, as a person or caller sees it. Not a layer-by-layer implementation list.

**Blocked by:** the numbers and titles of the tickets that gate this one, or "None (can start immediately)".

**Touches:** hotspot files, any migration, any live data change. Or "No hotspots".

**Status:** ready

- [ ] Acceptance criterion 1 (each one a test the `tdd` skill can start from)
- [ ] Acceptance criterion 2

</ticket-template>

Name modules and files that exist today, as the repo's work orders do. Avoid line numbers and code snippets: they go stale fast. One exception: when a prototype produced a snippet that encodes a decision more precisely than prose can (a state machine, a schema, a type shape), inline the decision-rich part and note that it came from a prototype.
