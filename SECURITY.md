# Security Policy

## Reporting a vulnerability

**Do not open a public issue.** Use GitHub's **private vulnerability
reporting** on this repository (the Security tab → *Report a
vulnerability*), or email **corey@dunaway.io** directly.

- Include reproduction steps and the affected commit.
- Fixes land through the normal PR flow; you are credited unless you
  prefer otherwise.

## Scope

Fleet law (AGENTS.md §5): no credentials ever live in a repository. The
gitleaks gate (pre-commit hook + CI) enforces it.  A hit is a
stop-everything event: revoke, rotate, scrub history, then resume.
