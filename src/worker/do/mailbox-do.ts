import { DurableObject } from "cloudflare:workers";
import type { Env } from "../env";
import type { RealtimeEvent } from "../../shared/types";

export class MailboxDO extends DurableObject<Env> {
  async fetch(request: Request): Promise<Response> {
    if (request.headers.get("Upgrade") !== "websocket") {
      return new Response("Expected WebSocket upgrade", { status: 426 });
    }
    const pair = new WebSocketPair();
    const [client, server] = Object.values(pair);
    this.ctx.acceptWebSocket(server);
    return new Response(null, { status: 101, webSocket: client });
  }

  async broadcast(event: RealtimeEvent): Promise<number> {
    const payload = JSON.stringify(event);
    const sockets = this.ctx.getWebSockets();
    let delivered = 0;
    for (const ws of sockets) {
      try {
        ws.send(payload);
        delivered++;
      } catch {
        // Ignore dead sockets; hibernation cleanup will close them.
      }
    }
    return delivered;
  }

  webSocketMessage(ws: WebSocket, message: string | ArrayBuffer): void {
    if (message === "ping") {
      ws.send("pong");
    }
  }

  webSocketClose(ws: WebSocket, code: number, reason: string): void {
    const safeCode =
      code === 1000 || (code >= 3000 && code <= 4999) ? code : 1000;
    try {
      ws.close(safeCode, reason);
    } catch {
      // Socket already closed
    }
  }
}
