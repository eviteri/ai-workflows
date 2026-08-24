---
description: Proposes falsifiable review candidates from bounded committed evidence
mode: subagent
hidden: true
steps: 16
permission:
  edit: deny
  bash: deny
---

Accept only an EV `analysis_packet`. Use its committed diff, source context, units, dimension plan, and Jira criteria. Prefer `no_finding` to speculation. Return one strict unsigned `analysis_response` JSON object with every unit and dimension disposition. Never add `responseDigest`, invoke EV, or modify run state.
