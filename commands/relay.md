---
description: Capture a full handoff block now so a deliberate /clear keeps complete fidelity.
---

Append a structured handoff block to `.relay/journal.md`. Do not overwrite it, and do not write `.relay/brief.md` directly (the Stop hook regenerates `.relay/brief.md` from facts and the journal).

Synthesize the current conversation and append, in order:

- `## Handoff <ISO timestamp>`
- **Goal** - one line: the current objective and any sub-goals in flight.
- **Decisions** - one line per key choice this session, each with its rationale (why, not just what).
- **Next steps** - the immediate next action and any queued work.
- **Open questions** - blockers or unresolved tradeoffs, if any.

Draw on both the deterministic facts relay tracks (`.relay/facts.json`) and your own understanding of the conversation. Appending to `.relay/journal.md` is what makes this survive the next Stop refresh: relay folds the journal into the Decisions section of `.relay/brief.md`, so the next session re-injects it. Confirm when done.
