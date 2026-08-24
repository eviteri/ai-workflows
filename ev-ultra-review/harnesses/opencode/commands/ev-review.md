---
description: Run the deterministic EV Ultra Review workflow
agent: ev-reviewer
---

Load the `ev-ultra-review` skill and run the deterministic workflow for the source described by the user. Reuse installed Jira and Bitbucket capabilities without requesting credentials for EV. For a remote source, use `prepare-host-artifact` rather than manually constructing digests, then supply every required artifact to the review command. Present canonical results and blockers exactly.
