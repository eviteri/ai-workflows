---
name: ev-finding-verification
description: Verify or dismiss code-review candidates using changed-path evidence, adversarial disproof, impact, and severity proof; excludes presentation and publication.
---

# EV Finding Verification

Attempt to falsify each candidate before accepting it. A verified finding needs an exact changed location, a falsifiable behavioral claim, material impact, an affected execution path, direct surrounding-context evidence beyond the isolated diff line, a real validation outcome, and a bounded remediation direction.

Prefer dismissal or a clearly unverified open question when the evidence does not meet the stated severity. Model agreement is not proof. Failed or blocked checks cannot validate a finding or support blocking eligibility.

Read [references/evidence-contract.md](references/evidence-contract.md) for severity thresholds, mandatory disproof targets, rejection filters, and the separate blocking gate.

Boundary: this skill does not choose output cosmetics, create comments, authorize publication, fetch Jira/Bitbucket data, execute commands, or advance workflow state.
