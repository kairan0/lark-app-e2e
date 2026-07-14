export default {
  name: "example-lark-app",
  identity: "user",
  chat: {
    id: process.env.LARK_E2E_CHAT_ID || null,
    name: process.env.LARK_E2E_BOT_NAME || null,
  },
  timeoutMs: Number(process.env.LARK_E2E_TIMEOUT_MS || 60_000),
  pollIntervalMs: 1_500,
  artifactPath: "data/lark-e2e/latest.json",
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
};
