import { describe, expect, it } from "vitest";
import { env } from "cloudflare:test";
import type { Env } from "../src/worker/env";
import type { RealtimeEvent } from "../src/shared/types";

const typedEnv = env as unknown as Env;

function nextMessage(ws: WebSocket): Promise<string> {
  return new Promise((resolve, reject) => {
    const onMessage = (event: MessageEvent) => {
      cleanup();
      resolve(typeof event.data === "string" ? event.data : String(event.data));
    };
    const onError = (err: Event) => {
      cleanup();
      reject(err);
    };
    const cleanup = () => {
      ws.removeEventListener("message", onMessage);
      ws.removeEventListener("error", onError);
    };
    ws.addEventListener("message", onMessage);
    ws.addEventListener("error", onError);
  });
}

describe("MailboxDO", () => {
  it("rejects non-WebSocket requests with 426", async () => {
    const stub = typedEnv.MAILBOX_DO.getByName("mb-do-reject");
    const response = await stub.fetch("https://mailbox.internal/ws");
    expect(response.status).toBe(426);
  });

  it("upgrades WebSocket, replies pong to ping, and broadcasts RPC events to connected clients", async () => {
    const stub = typedEnv.MAILBOX_DO.getByName("mb-do-ws");

    const res1 = await stub.fetch("https://mailbox.internal/ws", {
      headers: { Upgrade: "websocket" },
    });
    expect(res1.status).toBe(101);
    const ws1 = res1.webSocket;
    expect(ws1).toBeTruthy();
    ws1!.accept();

    const res2 = await stub.fetch("https://mailbox.internal/ws", {
      headers: { Upgrade: "websocket" },
    });
    expect(res2.status).toBe(101);
    const ws2 = res2.webSocket;
    expect(ws2).toBeTruthy();
    ws2!.accept();

    try {
      // Test ping -> pong
      const pongPromise = nextMessage(ws1!);
      ws1!.send("ping");
      expect(await pongPromise).toBe("pong");

      // Test RPC broadcast to both connected clients
      const event: RealtimeEvent = {
        type: "new_message",
        threadId: "th-42",
        messageId: "msg-99",
        mailboxId: "mb-do-ws",
      };

      const msg1Promise = nextMessage(ws1!);
      const msg2Promise = nextMessage(ws2!);

      const delivered = await stub.broadcast(event);
      expect(delivered).toBe(2);

      const [raw1, raw2] = await Promise.all([msg1Promise, msg2Promise]);
      expect(JSON.parse(raw1)).toEqual(event);
      expect(JSON.parse(raw2)).toEqual(event);
    } finally {
      ws1!.close(1000, "test complete");
      ws2!.close(1000, "test complete");
    }
  });
});
