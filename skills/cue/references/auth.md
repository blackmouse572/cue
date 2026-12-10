# Auth (pages behind sign-in)

Two options; both keep the sign-in out of the video.

## A. `login:` block (simple, per run)

`login` is a mapping: optional `url` + `steps`. The steps run before recording; the session carries over. Use `fill` (instant). Credentials come from a local gitignored file, never committed, never in reports.

```yaml
login:
  url: /sign-in
  steps:
    - fill: input[name=email]
      text: "<from local secret>"
    - fill: input[name=password]
      text: "<from local secret>"
    - click: "role=button[name=\"Sign in\"]"
    - waitFor: "[data-testid=dashboard]"
```

YAML can't read env vars → for secrets prefer B, or a `.ts` scenario reading `process.env` (see `scripted-setup.md`).

## B. `storageState:` (reuse a saved session)

1. Save once with Playwright (headed, sign in by hand):
   `bunx playwright open --save-storage=.auth/<env>-<role>.json <url>`
2. Scenario: `storageState: .auth/<env>-<role>.json` (relative to the current directory).
3. `.auth/` must be gitignored. Re-save when the session expires (redirect to sign-in = expired).

## Notes

- One state file per env + role (admin vs customer).
- Many apps rate-limit sign-in: don't loop `login:` runs, save a storageState once and reuse it.
