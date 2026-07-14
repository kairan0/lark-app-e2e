#!/usr/bin/env node

import { mkdir, writeFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { randomUUID } from "node:crypto";

import {
  collectBotReplies,
  parseRunnerArgs,
  repliesSatisfy,
  resolveChat,
  runLarkCli,
} from "./lark-cli.mjs";

const DEFAULT_ARTIFACT_PATH = "data/lark-e2e/latest.json";

function usage() {
  return [
    "Usage: node run.mjs --config <file> [options]",
    "",
    "Options:",
    "  --list              List configured cases without accessing Feishu",
    "  --case <id>         Run one case; repeat to run several",
    "  --allow-write       Unlock cases marked risk: write",
    "  --json              Print only the final JSON report",
  ].join("\n");
}

function sleep(milliseconds) {
  return new Promise((resolvePromise) => setTimeout(resolvePromise, milliseconds));
}

function validateConfig(config) {
  if (!config || typeof config !== "object") {
    throw new Error("E2E config must export an object");
  }

  if (!Array.isArray(config.cases) || config.cases.length === 0) {
    throw new Error("E2E config must define at least one case");
  }

  const ids = new Set();
  for (const testCase of config.cases) {
    if (!testCase?.id || !testCase?.message) {
      throw new Error("Every E2E case needs id and message");
    }
    if (ids.has(testCase.id)) {
      throw new Error(`Duplicate E2E case id: ${testCase.id}`);
    }
    if (!testCase.expect?.replyIncludes?.length) {
      throw new Error(`E2E case ${testCase.id} needs expect.replyIncludes`);
    }
    if (!["read-only", "write"].includes(testCase.risk || "read-only")) {
      throw new Error(`E2E case ${testCase.id} has an invalid risk`);
    }
    ids.add(testCase.id);
  }
}

async function loadConfig(configPath) {
  const absolutePath = resolve(configPath);
  const module = await import(`${pathToFileURL(absolutePath).href}?t=${Date.now()}`);
  const config = module.default;
  validateConfig(config);
  return config;
}

function selectCases(config, caseIds) {
  if (caseIds.length === 0) {
    return config.cases;
  }

  const selected = caseIds.map((caseId) => {
    const testCase = config.cases.find((candidate) => candidate.id === caseId);
    if (!testCase) {
      throw new Error(`Unknown E2E case: ${caseId}`);
    }
    return testCase;
  });

  return [...new Map(selected.map((testCase) => [testCase.id, testCase])).values()];
}

async function waitForReplies({
  chatId,
  identity,
  sourceMessageId,
  startedAt,
  testCase,
  timeoutMs,
  pollIntervalMs,
}) {
  const deadline = Date.now() + timeoutMs;
  let replies = [];

  while (Date.now() < deadline) {
    const envelope = await runLarkCli([
      "im",
      "+chat-messages-list",
      "--as",
      identity,
      "--chat-id",
      chatId,
      "--start",
      startedAt,
      "--order",
      "asc",
      "--page-size",
      "50",
      "--no-reactions",
      "--format",
      "json",
    ]);

    replies = collectBotReplies(envelope, sourceMessageId);
    if (repliesSatisfy(testCase, replies)) {
      return replies;
    }

    await sleep(pollIntervalMs);
  }

  const seen = replies.map((reply) => reply.content).join(" | ") || "none";
  throw new Error(`Timed out waiting for expected reply; observed: ${seen}`);
}

async function runCase({
  config,
  testCase,
  chat,
  allowWrite,
}) {
  const risk = testCase.risk || "read-only";
  if (risk === "write" && !allowWrite) {
    throw new Error("Write case is locked; obtain user confirmation and pass --allow-write");
  }

  const identity = config.identity || "user";
  const timeoutMs = testCase.timeoutMs || config.timeoutMs || 60_000;
  const pollIntervalMs = config.pollIntervalMs || 1_500;
  const context = {
    config,
    env: process.env,
    runCli: runLarkCli,
    testCase,
  };
  const before = config.beforeCase
    ? await config.beforeCase(context)
    : null;
  const startedAt = new Date(Date.now() - 2_000).toISOString();
  const idempotencyKey = `e2e-${testCase.id.slice(0, 18)}-${randomUUID().slice(0, 12)}`;
  const start = Date.now();
  const sendEnvelope = await runLarkCli([
    "im",
    "+messages-send",
    "--as",
    identity,
    "--chat-id",
    chat.chat_id,
    "--text",
    testCase.message,
    "--idempotency-key",
    idempotencyKey,
    "--format",
    "json",
  ]);
  const sourceMessageId = sendEnvelope?.data?.message_id;

  if (!sourceMessageId) {
    throw new Error("lark-cli send did not return a message_id");
  }

  const replies = await waitForReplies({
    chatId: chat.chat_id,
    identity,
    sourceMessageId,
    startedAt,
    testCase,
    timeoutMs,
    pollIntervalMs,
  });
  const evidence = config.verifyCase
    ? await config.verifyCase({
      ...context,
      before,
      replies,
      sourceMessageId,
    })
    : null;

  return {
    id: testCase.id,
    status: "passed",
    risk,
    durationMs: Date.now() - start,
    sourceMessageId,
    replies,
    evidence,
  };
}

async function writeReport(path, report) {
  await mkdir(dirname(path), { recursive: true });
  await writeFile(path, `${JSON.stringify(report, null, 2)}\n`, "utf8");
}

async function main() {
  if (existsSync(".env") && typeof process.loadEnvFile === "function") {
    process.loadEnvFile(".env");
  }

  const options = parseRunnerArgs(process.argv.slice(2));
  if (options.help) {
    console.log(usage());
    return;
  }
  if (!options.configPath) {
    throw new Error(`--config is required\n\n${usage()}`);
  }

  const config = await loadConfig(options.configPath);
  const cases = selectCases(config, options.caseIds);

  if (options.list) {
    for (const testCase of cases) {
      console.log(`${testCase.id}\t${testCase.risk || "read-only"}\t${testCase.message}`);
    }
    return;
  }

  const authStatus = await runLarkCli(
    ["auth", "status", "--json", "--verify"],
    { expectEnvelope: false },
  );
  const identity = config.identity || "user";
  if (
    authStatus?.verified !== true
    || authStatus?.identities?.[identity]?.status !== "ready"
  ) {
    throw new Error(`lark-cli ${identity} identity is not ready`);
  }
  const chat = await resolveChat({
    chatId: config.chat?.id,
    chatName: config.chat?.name,
    identity,
  });
  const results = [];

  for (const testCase of cases) {
    try {
      const result = await runCase({
        config,
        testCase,
        chat,
        allowWrite: options.allowWrite,
      });
      results.push(result);
      if (!options.json) {
        console.log(`PASS ${result.id} (${result.durationMs} ms)`);
      }
    } catch (error) {
      const result = {
        id: testCase.id,
        status: "failed",
        risk: testCase.risk || "read-only",
        error: String(error?.message || error),
      };
      results.push(result);
      if (!options.json) {
        console.error(`FAIL ${result.id}: ${result.error}`);
      }
    }
  }

  const report = {
    app: config.name || null,
    generatedAt: new Date().toISOString(),
    chat: {
      name: chat.name || config.chat?.name || null,
    },
    passed: results.filter((result) => result.status === "passed").length,
    failed: results.filter((result) => result.status === "failed").length,
    results,
  };
  const artifactPath = config.artifactPath || DEFAULT_ARTIFACT_PATH;
  await writeReport(artifactPath, report);

  if (options.json) {
    console.log(JSON.stringify(report, null, 2));
  } else {
    console.log(`Report: ${artifactPath}`);
  }

  if (report.failed > 0) {
    process.exitCode = 1;
  }
}

main().catch((error) => {
  console.error(error.message || error);
  process.exitCode = 1;
});
