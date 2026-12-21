---
title: Status
toolGroups: [brain-health]
---

## Status

Status shows the whole box at a glance: whether your memory core is healthy, how much it is used and what it costs. It does not summarise your content. Pick a section on the left; its cards show on the right.

- **Overview**: the headline, and everything that needs attention.
- **Use**: how much people use this memory core.
- **Compute**: processor, memory, disk and the database.
- **Memory core**: capacity, items, facts and the memory index.
- **Spend**: model spend and calls, by day.
- **Queues and workers**: background jobs, the memory core's processes and syncs.
- **Sidecars**: every container beside the memory core, on or off.
- **Providers**: the embedding and extraction providers, and outages.
- **Version and updates**: what runs, what is new, and the backups.

The old Dashboard address opens Status. The deep operator view is **Debug**, and **Traces** shows each turn.

## Assistant

- "How big is my memory core now?"
- "Am I close to needing a second memory core?"
- "How is retrieval quality looking?"

The assistant reads the same capacity figure as the dial. It cannot act on this screen.

## Technical

- **Memory core capacity** compares your content with the split policy: watch at 40,000 documents or 100,000 passages, split at 100,000 documents or 250,000 passages. Past that, start a second memory core. It is a search-quality limit, not a storage one.
- The dial also shows the weekly retrieval score from the recall evaluation.
- Spend is summed from the cost of each traced model call.
- Tools: `brain_capacity`, `recall_eval`, `box_status`.
