---
name: lark-app-e2e
description: Run safe end-to-end checks against a Feishu/Lark app or bot with the official lark-cli. Use when an agent needs to send real test messages, wait for bot replies, validate message flow, capture failure evidence, compare Base state, or replace repetitive manual Feishu app verification with declarative cases.
---

# Lark App E2E

Use the bundled runner for transport and polling. Keep app-specific messages and
assertions in a repository config module.

## Prerequisites

1. Read the installed official `lark-shared`, `lark-im`, and `lark-base` skills
   before changing authentication, identity, scopes, or Base access.
2. Confirm `lark-cli auth status --json --verify` succeeds with the intended
   profile and user identity.
3. Confirm the app process is running and has loaded the code under test.
4. Prefer an exact P2P bot name or an explicit test `chat_id`.

Never expose app secrets or tokens. If macOS Keychain is unavailable in a
sandbox, rerun with user-approved access to the normal login environment. Do
not use `keychain-downgrade` as a workaround.

## Run Tests

Prefer the repository's package command when present:

```bash
npm run test:e2e:lark -- --list
npm run test:e2e:lark -- --case <case-id>
npm run test:e2e:lark
```

Otherwise resolve the directory containing this `SKILL.md` and call its runner
while keeping the application repository as the working directory:

```bash
node <skill-directory>/scripts/run.mjs --config <config.mjs>
```

The runner performs these steps sequentially:

1. Verify lark-cli authentication.
2. Resolve the exact P2P chat.
3. Run the optional `beforeCase` snapshot hook.
4. Send one message as the configured identity with an idempotency key.
5. Poll chat history until the expected bot reply fragments appear.
6. Run the optional `verifyCase` hook for local state, logs, APIs, or Base.
7. Write a machine-readable report under the configured artifact path.

Treat a timeout as evidence, not permission to resend repeatedly. Inspect the
report and app logs before retrying.

## Define Cases

Export one config object with declarative cases and optional hooks:

```javascript
export default {
  name: "example-app",
  identity: "user",
  chat: { name: process.env.LARK_E2E_BOT_NAME },
  cases: [
    {
      id: "health-check",
      risk: "read-only",
      message: "status",
      expect: {
        minimumBotReplies: 1,
        replyIncludes: ["ready"],
      },
    },
  ],
  async beforeCase(context) {
    return null;
  },
  async verifyCase(context) {
    return null;
  },
};
```

Use hooks only for application-specific evidence. The runner context includes
`runCli`, `testCase`, `sourceMessageId`, `replies`, `before`, and `env`.

## Safety

- Default cases to `risk: "read-only"`.
- Mark any case that can create, update, delete, confirm, or publish data as
  `risk: "write"`.
- Obtain explicit user confirmation before running a write case, then pass
  `--allow-write`. Never add this flag automatically after a failure.
- Keep cases sequential so replies remain attributable to their source message.
- Assert expected side effects and unexpected side effects separately.
- Keep generated reports in an ignored runtime directory; do not commit copied
  production messages, tokens, chat histories, or Base exports.
- Handle lark-cli exit code 10 according to `lark-shared`; never append `--yes`
  without explicit confirmation.

## Extend

Add cases in the app repository instead of editing the runner. Add reusable
lark-cli transport or pagination behavior only to
`<skill-directory>/scripts/lark-cli.mjs`. Keep UI automation as a separate
fallback for behavior that OpenAPI cannot observe.
