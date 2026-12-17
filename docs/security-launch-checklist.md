# Security launch checklist

What has to hold before eXocortex is opened to tenants nobody here knows: the
first real multi-tenant launch, with external accounts and their own data
(issue #181, ADR-133). Until then the deployment is invitation only, and this
checklist is not yet due. It is written now so that the gate exists before
the date does, and so that a finding still has time to be fixed.

This document never describes an open vulnerability (`CLAUDE.md`, rule 17).
It names classes and commands; the technical detail of any finding lives in
a private advisory or a page in the deployment's own workspace.

## The rule

The multi-tenant launch happens only when both of these exist for the commit
that goes live:

1. **A releasable release suite on the release commit.**
   `pnpm security-lab:release` run on that commit, with `releasable: true` in
   `security-lab/reports/release/release.json`: every part green (static
   checks with images, the container broker, the lab's suite, OWASP ZAP),
   the working tree clean, and the build artefacts built from that commit
   (`.build-marker`). A green run on another commit, on a dirty tree, or one
   with a part "not run" does not count.
2. **A documented approval** (below), written after that run and naming it.

Neither replaces the other: the suite says what the tests found, the
approval says that a person read it, assessed what is accepted, and decided.

## What blocks

- **Every open high or critical finding blocks the launch.** That is a
  Trivy finding of severity HIGH or CRITICAL, a Semgrep finding of severity
  ERROR, a ZAP alert of risk High, a red case of the lab's suite or of the
  broker check, and any finding from another source (a report under
  `SECURITY.md`, a review, a private advisory) rated high or critical. Open
  means not fixed and live.
- **An accepted finding is assessed before the approval**, each one: the
  entries of `security-lab/semgrep/baseline.json`,
  `security-lab/trivy/exceptions.json` and `security-lab/zap/exceptions.json`
  and of `.dependency-audit.json` that the release run counted. For each, the
  approval records whether the reason still holds for the launch, and for a
  high or critical one why it is not reachable in this deployment. An
  exception that would expire within the first 30 days after the launch is
  renewed or fixed first. The assessment of a high or critical one is
  private, like the finding.
- **A medium finding does not block by itself**, but the approval lists the
  open ones with a date by which each is fixed.

## The approval

- **Who approves:** the maintainer, who runs the deployment and owns the
  repository. Nobody else can approve on their behalf, and an agent never
  does: an agent may run the release suite and prepare the record, not sign
  it.
- **Where it is kept:** a page in the deployment's own workspace (the same
  private place `docs/security.md` names for an open finding), titled with
  the date and the short commit, with `release.md` and `release.json` of the
  run attached. The public side carries no more than the fact that the
  launch was approved and the commit it was approved for.
- **What it records:** the commit and the release run (its date, verdict,
  the Trivy database's date and each part's numbers, as `release.md` has
  them); the assessment of every accepted finding as described above; the
  open medium findings with their dates; any point of the list below that
  does not hold, with the reason the launch may go ahead anyway; the date of
  the decision.

A launch that changes the commit after the approval needs the suite again on
the new commit, and an approval that names it.

## Where things stand

Status of 2026-12-17. A point is ticked when it is in place, not when the
launch is due.

- [x] A closed lab with synthetic data whose isolation is proven on every run
      from inside and from the host (`security-lab/`, ADR-133).
- [x] A PR suite on every push in CI: cross-tenant access and IDOR, token
      scopes and page confinement, withdrawn shares, tokens, memberships and
      sessions, open realtime connections, XSS, CSRF, browser sessions, the
      address check across a DNS change (#178), foreign text and the built-in
      AI, the regressions for #177 and #179, and the container broker's
      container half (#180).
- [x] Static checks with project rules and the public security rules
      (Semgrep), and dependencies, configuration and images (Trivy), every
      accepted finding with a reason and an expiry.
- [x] OWASP ZAP against the lab, passive in the release suite; the active
      scan on request.
- [x] A release suite as one command with one report per commit
      (`pnpm security-lab:release`, ADR-133 point 20).
- [x] A private reporting path and rules for writing about a finding
      (`SECURITY.md`, `docs/security.md`).
- [x] Secret scanning and dependency advisories as hard gates of every
      build (`scripts/build.sh`).
- [ ] A releasable release suite on the release commit. Due when a launch
      commit is chosen; the suite runs green on the current state.
- [ ] The documented approval. Due after that run.

## How to run it

```bash
bash scripts/build.sh                 # the artefacts the lab tests, for HEAD
pnpm security-lab:release             # static, broker, lab and suite, ZAP passive, down
SECURITY_LAB_ZAP_ACTIVE=1 pnpm security-lab:release --active   # with the active scan
```

About fifteen minutes on the deployment host with the images cached, the
active scan ten more. The report is `security-lab/reports/release/release.md`;
`security-lab/README.md` explains each part.
