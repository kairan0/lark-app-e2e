import { execFile } from "node:child_process";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);
const QUIET_CLI_ENV = Object.freeze({
  LARKSUITE_CLI_NO_UPDATE_NOTIFIER: "1",
  LARKSUITE_CLI_NO_SKILLS_NOTIFIER: "1",
});

export function parseCliJson(text, label = "lark-cli") {
  try {
    return JSON.parse(text);
  } catch (error) {
    throw new Error(`${label} did not return valid JSON: ${error.message}`);
  }
}

export function parseCliEnvelope(stdout, label = "lark-cli") {
  const envelope = parseCliJson(String(stdout || "").trim(), label);

  if (envelope?.ok !== true) {
    throw new Error(`${label} returned an unsuccessful response`);
  }

  return envelope;
}

function formatCliFailure(error, label) {
  const stderr = String(error?.stderr || "").trim();
  let envelope;

  if (stderr) {
    try {
      envelope = JSON.parse(stderr);
    } catch {
      envelope = null;
    }
  }

  const detail = envelope?.error;
  const lines = [
    detail?.message || stderr || error?.message || `${label} failed`,
    detail?.hint,
  ].filter(Boolean);

  if (/keychain (get failed|not initialized)/i.test(lines.join(" "))) {
    lines.push(
      "Run the command in the normal login environment where macOS Keychain is available; do not use keychain-downgrade.",
    );
  }

  return new Error(`${label}: ${lines.join(" ")}`);
}

export async function runLarkCli(args, {
  cwd = process.cwd(),
  env = process.env,
  expectEnvelope = true,
} = {}) {
  const label = `lark-cli ${args.slice(0, 2).join(" ")}`;

  try {
    const { stdout } = await execFileAsync("lark-cli", args, {
      cwd,
      env: {
        ...env,
        ...QUIET_CLI_ENV,
      },
      maxBuffer: 10 * 1024 * 1024,
    });

    return expectEnvelope
      ? parseCliEnvelope(stdout, label)
      : parseCliJson(String(stdout || "").trim(), label);
  } catch (error) {
    throw formatCliFailure(error, label);
  }
}

function collectObjects(value, predicate, matches = []) {
  if (Array.isArray(value)) {
    for (const item of value) {
      collectObjects(item, predicate, matches);
    }
    return matches;
  }

  if (!value || typeof value !== "object") {
    return matches;
  }

  if (predicate(value)) {
    matches.push(value);
  }

  for (const child of Object.values(value)) {
    collectObjects(child, predicate, matches);
  }

  return matches;
}

export function findChatByName(envelope, chatName) {
  const chats = collectObjects(
    envelope,
    (item) => typeof item.chat_id === "string" && typeof item.name === "string",
  ).filter((chat) => chat.name === chatName);

  const uniqueChats = [...new Map(
    chats.map((chat) => [chat.chat_id, chat]),
  ).values()];

  if (uniqueChats.length === 0) {
    throw new Error(`No P2P chat exactly matched bot name: ${chatName}`);
  }

  if (uniqueChats.length > 1) {
    throw new Error(`Multiple P2P chats matched bot name: ${chatName}`);
  }

  return uniqueChats[0];
}

export async function resolveChat({
  chatId,
  chatName,
  identity = "user",
  runCli = runLarkCli,
}) {
  if (chatId) {
    return { chat_id: chatId, name: chatName || null };
  }

  if (!chatName) {
    throw new Error("Configure chat.id or chat.name");
  }

  const envelope = await runCli([
    "im",
    "+chat-list",
    "--types",
    "p2p",
    "--as",
    identity,
    "--page-size",
    "100",
    "--sort",
    "active_time",
    "--format",
    "json",
  ]);

  return findChatByName(envelope, chatName);
}

export function collectBotReplies(envelope, sourceMessageId) {
  const messages = envelope?.data?.messages;
  if (!Array.isArray(messages)) {
    throw new Error("lark-cli message history did not include a messages array");
  }

  const sourceIndex = messages.findIndex(
    (message) => message.message_id === sourceMessageId,
  );

  if (sourceIndex === -1) {
    return [];
  }

  return messages
    .slice(sourceIndex + 1)
    .filter((message) => message?.sender?.sender_type !== "user")
    .map((message) => ({
      messageId: message.message_id,
      content: String(message.content || ""),
      senderName: message?.sender?.name || message?.sender?.id || "unknown",
      updated: Boolean(message.updated),
    }));
}

export function repliesSatisfy(testCase, replies) {
  const expected = testCase.expect || {};
  const combined = replies.map((reply) => reply.content).join("\n");
  const includes = expected.replyIncludes || [];
  const minimum = expected.minimumBotReplies ?? 1;

  return replies.length >= minimum
    && includes.every((fragment) => combined.includes(fragment));
}

export async function countBaseRecords({
  baseToken,
  tableId,
  identity = "user",
  runCli = runLarkCli,
}) {
  if (!baseToken || !tableId) {
    return null;
  }

  let count = 0;
  let offset = 0;

  while (true) {
    const envelope = await runCli([
      "base",
      "+record-list",
      "--base-token",
      baseToken,
      "--table-id",
      tableId,
      "--offset",
      String(offset),
      "--limit",
      "200",
      "--as",
      identity,
      "--format",
      "json",
    ]);
    const page = envelope?.data;
    const records = Array.isArray(page?.data)
      ? page.data
      : Array.isArray(page?.record_id_list)
        ? page.record_id_list
        : null;

    if (!records) {
      throw new Error("lark-cli Base response did not include records");
    }

    count += records.length;

    if (!page.has_more) {
      return count;
    }

    if (records.length === 0) {
      throw new Error("lark-cli Base pagination did not advance");
    }

    offset += records.length;
  }
}

export function parseRunnerArgs(argv) {
  const options = {
    allowWrite: false,
    caseIds: [],
    configPath: null,
    json: false,
    list: false,
  };

  for (let index = 0; index < argv.length; index += 1) {
    const argument = argv[index];

    if (argument === "--allow-write") {
      options.allowWrite = true;
    } else if (argument === "--case") {
      options.caseIds.push(argv[++index]);
    } else if (argument === "--config") {
      options.configPath = argv[++index];
    } else if (argument === "--json") {
      options.json = true;
    } else if (argument === "--list") {
      options.list = true;
    } else if (argument === "--help" || argument === "-h") {
      options.help = true;
    } else {
      throw new Error(`Unknown argument: ${argument}`);
    }
  }

  if (options.caseIds.some((caseId) => !caseId)) {
    throw new Error("--case requires an id");
  }

  return options;
}
