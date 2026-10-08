---
name: domain-modeling
description: Build and sharpen the project's domain model. Use when discussing what the app's words mean, writing or editing docs/GLOSSARY.md, naming a new concept, or recording a decision in docs/DECISIONS.md.
---

# Domain Modeling

Adapted for this repo from Matt Pocock's skills (MIT, https://github.com/mattpocock/skills; see LICENSE).

Build and sharpen the project's domain model actively as you design. This is the *active* discipline:
- challenging terms;
- inventing edge-case scenarios;
- writing the glossary and the decisions down the moment they settle.

Merely *reading* `docs/GLOSSARY.md` for vocabulary is not this skill; any skill can do that. This skill is for when you're changing the model, not just using it.

## Files

- `docs/GLOSSARY.md`: the one glossary. This repo has a single context.
- `docs/DECISIONS.md`: the decisions log, `D-NNN` entries. It plays the part ADRs play elsewhere. There is no `docs/adr/`.
- AGENTS.md and DESIGN.md hold the rules. The glossary only defines words.

## During the work

### Challenge against the glossary

When someone uses a term that conflicts with `docs/GLOSSARY.md`, say so at once: "The glossary defines a proposed change as one that waits for a person to accept it, but you seem to mean an edit that has already landed. Which is it?"

### Sharpen fuzzy language

When a term is vague or overloaded, propose a precise one: "You're saying 'review'. Do you mean the Review stage, a reviewer's packet, or the review of proposed changes? Those are different things."

The words people see on screen follow the glossary's `_Avoid_` lines. For example, it is "expert", not SME; "exhibits" for what TSI provides; "CRM", not Zoho.

### Discuss concrete scenarios

When domain relationships are being discussed, stress-test them with specific scenarios. Invent cases that probe the edges, so that the boundaries between concepts become precise. For example: a practice RFP that is also closed, a proposed change whose answer moved on, or an act taken through Ask on an RFP that closed mid-turn.

### Cross-reference with the code

When someone states how something works, check whether the code agrees. Surface any contradiction: "The code refuses proposed changes on a closed RFP, but you just said a closed RFP's notes can still change. Which is right?"

Finding facts is your job, never the person's. Ask them only for decisions.

### Update the glossary inline

When a term is settled, update `docs/GLOSSARY.md` right then. Don't batch these up. Use the format in [GLOSSARY-FORMAT.md](./GLOSSARY-FORMAT.md).

The glossary holds no implementation details. It is not a spec, a scratch pad or a home for implementation decisions. It is a glossary and nothing else. How a word maps onto code belongs in the work order.

### Recording decisions

**Every product decision goes in `docs/DECISIONS.md`.** That covers anything Connor, Nikki or a super admin chose, and any change to a rule in AGENTS.md. Use the format in [DECISIONS-FORMAT.md](./DECISIONS-FORMAT.md).

**A technical decision you would record on your own** needs all three of these to be true:

1. **Hard to reverse:** changing your mind later costs something real.
2. **Surprising without context:** a future reader will wonder "why did they do it this way?"
3. **The result of a real trade-off:** there were genuine alternatives, and one was picked for specific reasons.

If any of the three is missing, put it in the PR description instead.

**Numbers come from the coordinator.** Several threads add decisions at once, so ask the coordinator for the next `D-NNN` before writing one. `docs/DECISIONS.md` is a hotspot, so tell the coordinator before merging a change to it.
