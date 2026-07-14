import { describe, it } from "node:test";
import assert from "node:assert/strict";

import {
  collectBotReplies,
  countBaseRecords,
  findChatByName,
  parseCliEnvelope,
  parseCliJson,
  parseRunnerArgs,
  repliesSatisfy,
} from "../scripts/lark-cli.mjs";

describe("Lark app E2E runner", () => {
  it("accepts only successful lark-cli JSON envelopes", () => {
    assert.equal(
      parseCliEnvelope('{"ok":true,"data":{"value":1}}').data.value,
      1,
    );
    assert.throws(
      () => parseCliEnvelope('{"ok":false,"error":{"message":"no"}}'),
      /unsuccessful response/,
    );
  });

  it("accepts auth status JSON without a business envelope", () => {
    assert.equal(
      parseCliJson('{"verified":true,"identity":"user"}').verified,
      true,
    );
  });

  it("resolves an exact unique P2P chat name", () => {
    const envelope = {
      data: {
        chats: [
          { chat_id: "chat-1", name: "Test Bot" },
          { chat_id: "chat-2", name: "Test Bot Staging" },
        ],
      },
    };

    assert.equal(findChatByName(envelope, "Test Bot").chat_id, "chat-1");
    assert.throws(
      () => findChatByName(envelope, "Missing"),
      /No P2P chat exactly matched/,
    );
  });

  it("collects bot replies after the source message", () => {
    const replies = collectBotReplies({
      data: {
        messages: [
          { message_id: "old", sender: { sender_type: "app" }, content: "old" },
          { message_id: "source", sender: { sender_type: "user" }, content: "test" },
          { message_id: "ack", sender: { sender_type: "app", name: "Bot" }, content: "received" },
          { message_id: "final", sender: { sender_type: "app", name: "Bot" }, content: "ready" },
        ],
      },
    }, "source");

    assert.deepEqual(replies.map((reply) => reply.content), ["received", "ready"]);
    assert.equal(repliesSatisfy({
      expect: { minimumBotReplies: 2, replyIncludes: ["ready"] },
    }, replies), true);
  });

  it("counts paginated Base records", async () => {
    const pages = [
      { ok: true, data: { data: [{}, {}], has_more: true } },
      { ok: true, data: { data: [{}], has_more: false } },
    ];
    const calls = [];
    const count = await countBaseRecords({
      baseToken: "base-token-placeholder",
      tableId: "table-placeholder",
      runCli: async (args) => {
        calls.push(args);
        return pages.shift();
      },
    });

    assert.equal(count, 3);
    assert.equal(calls[1][calls[1].indexOf("--offset") + 1], "2");
  });

  it("parses repeatable cases and write unlock separately", () => {
    assert.deepEqual(
      parseRunnerArgs([
        "--config",
        "cases.mjs",
        "--case",
        "one",
        "--case",
        "two",
        "--allow-write",
      ]),
      {
        allowWrite: true,
        caseIds: ["one", "two"],
        configPath: "cases.mjs",
        json: false,
        list: false,
      },
    );
  });
});
