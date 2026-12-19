# Deep dive: web-agent testing for QuickCart

## Executive decision

**Best agent for exploratory web-UI testing and eventual account-creation coverage: [`pierridotite/web-agent-testers`](https://github.com/pierridotite/web-agent-testers).** It is the web-specific companion to the mobile tester previously evaluated. It explores with browser personas, can interact with forms, records each path as a normal Playwright test, and documents test-account secrets and one-time-code retrieval. Its CI action replays generated tests without an LLM.

**Important qualification:** this repository does not provision a safe backend, test database, or email sink. It only drives the website. It must be pointed at an isolated environment before submitting a real signup. Also, the autonomous exploration is a Claude Code plugin; this sandbox has no `claude` CLI. The test produced here is therefore a deterministic Playwright E2E test with a stubbed signup API—not a claim that the external AI exploration ran.

## Why this is the best fit

The QuickCart request is not just “click a few pages”: seller signup has several inputs, client-side validation, a server-side write, and an email OTP step. A useful tester needs to handle browser form entry, safely source credentials, obtain an OTP from a test inbox, and leave a replayable test behind.

`web-agent-testers` fits that shape better than the mobile-only repo or a generic browser agent:

- **Web-first persona exploration.** It documents seven personas: three desktop and four phone profiles, with Chromium, WebKit, and Firefox engines, locale, dark mode, reduced motion, and high-contrast settings. These are browser emulations, not seven physical phones.
- **Forms and account data.** The `wat` browser commands can fill fields with made-up test data or named test-account fields. `accounts.json` stores environment-variable *names*, not credential values.
- **OTP support.** A test account field can be backed by a command that reads the newest code from a test mailbox (the project gives Mailpit as an example). The command runs during exploration and replay; the OTP is not written into the trace.
- **Useful test output.** Explored paths compile to ordinary Playwright tests. The GitHub Action replays them against a supplied preview URL with no model, and can attach a summary to the PR.
- **Security guidance.** The project treats the target page as untrusted and documents secret redaction. It also explicitly warns that Playwright reports/traces and uploaded artifacts can reveal values typed during replay. Use synthetic, low-privilege test accounts and never put real credentials in an artifact-producing run.

References: [project README](https://github.com/pierridotite/web-agent-testers), [security model](https://github.com/pierridotite/web-agent-testers/blob/main/docs/security.md), [GitHub Action and replay inputs](https://github.com/pierridotite/web-agent-testers/blob/main/docs/github-action.md), [account-variable example](https://github.com/pierridotite/web-agent-testers/blob/main/examples/accounts.json), [OTP sign-in example](https://github.com/pierridotite/web-agent-testers/blob/main/examples/tests/tom-sign-in-with-a-code.spec.ts).

## Shortlist compared

| Project | Strengths for this request | Why it is not the primary choice here |
|---|---|---|
| [`pierridotite/web-agent-testers`](https://github.com/pierridotite/web-agent-testers) | Web persona exploration; generated/replayable Playwright paths; documented account variables, secret handling, and OTP command hooks. | Exploration requires its Claude Code plugin/LLM. It does not isolate server-side writes. No `claude` CLI is installed in this sandbox. |
| [`test-zeus-ai/testzeus-hercules`](https://github.com/test-zeus-ai/testzeus-hercules) | Broader QA engine: UI, API, read-only database queries, accessibility, visual/layout checks, web and mobile. Plain-language/JSON/Gherkin cases and secret references; supports local or OpenAI-compatible model endpoints. | More setup than needed for a focused web signup. Its current README requires Python 3.13+ and a model endpoint; this sandbox has Python 3.11. |
| [`zachblume/autospec`](https://github.com/zachblume/autospec) | Point it at a URL; it explores and writes Playwright specs. Node 22 is available here. | Requires a hosted model API key. Its README does not document the same OTP-mailbox flow or explicit write-safety controls, so it is a weaker fit for real registration. |
| [`mozarkai/optics-framework`](https://github.com/mozarkai/optics-framework) | Cross-platform web/mobile/TV automation; data-driven tests, recorder, AI/MCP options, and self-healing locators. | Strong when physical/device coverage is the goal; test flows are more deliberately authored and the setup is heavier for this web signup smoke test. |
| [`browser-use/browser-use`](https://github.com/browser-use/browser-use) | General-purpose browser automation for agents. | A browser-control library rather than the most appropriate test/report/replay workflow for this task. |

The selection is based on the stated need—persona-driven website testing with a path to signup and OTP—not popularity. None of these tools makes a production backend safe to mutate.

## QuickCart-specific safety finding

The signup flow must not be exercised against the Vercel preview until its API target is verified as isolated:

- [`src/lib/api.js`](../src/lib/api.js) falls back to `https://quickcart-api-f7x7.onrender.com` when `VITE_API_URL` is not set. The Vercel preview's effective override has not been confirmed.
- [`server/src/routes/seller-auth.js`](../server/src/routes/seller-auth.js) handles `POST /api/auth/signup` by inserting a seller into MongoDB and sending an email verification code. That is a real state change, not a harmless browser click.
- The full test needs an isolated database and a non-delivering test mailbox (for example, Mailpit). A synthetic `.test` address alone is not a substitute for backend isolation.

Accordingly, **no live account, real OTP email, order, or payment is created or attempted** by the E2E test added here.

## Artifact produced: mocked signup E2E

[`tests/e2e/signup-mocked.spec.js`](../tests/e2e/signup-mocked.spec.js) adds two Playwright cases:

1. A mismatched password is rejected client-side and no signup request is made.
2. Valid synthetic seller details produce exactly one intercepted `POST /api/auth/signup`, and the mocked `201` response opens the email-verification UI.

The request interception handles the browser CORS preflight locally, mocks only the signup endpoint, blocks other API requests and non-read-only network calls, and aborts other off-origin traffic. The email uses the reserved `.test` domain; all values are test-only. The OTP is **not** submitted, because this run does not have a test mailbox.

This provides a meaningful UI-to-verification regression check without claiming to validate Mongo persistence, email delivery, OTP acceptance, or account login. Those require the isolated staging setup described below.

## Recommended full-staging setup

1. Configure the Vercel preview build to use a **branch-scoped test API** via `VITE_API_URL`; verify that API uses a disposable Mongo database, not the shared Render service or production collections.
2. Route verification mail to Mailpit/MailHog or an equivalent non-delivering test inbox. Provide the OTP reader as a local/CI command, with any credentials stored in Vercel/GitHub secrets—not in chat, source, traces, or fixtures.
3. Run `web-agent-testers` exploration against that staging URL with only synthetic data. Ask the tester to cover seller signup, OTP verification, sign-in, and a read-only landing in the seller workspace; explicitly stop before checkout, orders, or payments.
4. Review the exploration report and generated Playwright path. Keep real secrets out of the default artifact-uploading action; the upstream security guide warns that Playwright reports/traces can reveal replayed values.
5. Replay the generated test in CI against the same isolated environment. Pin third-party GitHub Actions to reviewed commit SHAs before relying on them in a protected workflow.

## Validation result

The new spec was syntax-checked and discovered as four test instances (two scenarios across desktop Chromium and Pixel 7 Chromium). The hosted [QuickCart QA run 50536023059](https://github.com/Ad3n1x/QuickCart/actions/runs/50536023059) passed its static/API job and its browser, mobile, and performance job, which runs the repository's complete Playwright E2E suite against the CI-built app. The read-only remote-preview persona job was skipped because this run intentionally supplied no preview URL. No real signup or email was sent.

## Current execution limits

- The sandbox has Node 22 and the repository's `@playwright/test`, but no local Playwright browser cache was available; the existing GitHub workflow installs Chromium on its runner.
- The sandbox has no Claude Code CLI, so the autonomous `web-agent-testers` exploration cannot be launched here. Its generated-test replay model and the deterministic QuickCart Playwright suite are usable without that exploration step.
- Local Python is 3.11, below the Hercules README's stated Python 3.13 minimum. Autospec would need a model API key; no such key is assumed or requested.

## Bottom line

Use **`web-agent-testers` for exploratory persona testing once a safe staging API and OTP mailbox exist**, then keep the resulting path as a regular Playwright regression test. For this branch and the sandbox's current constraints, the implemented **mocked Playwright signup test** is the safest runnable artifact; it tests the browser flow while guaranteeing the backend write is intercepted.
