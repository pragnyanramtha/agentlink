import { WebSocket } from "ws";
import { type ServerFrame, ServerFrameSchema } from "../../relay/protocol.ts";

/** Redeems a short invite code: fetches the sealed invite once, without joining anything. */
export function fetchCode(relayUrl: string, id: string): Promise<{ nonce: string; ct: string }> {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(relayUrl, { handshakeTimeout: 10_000, maxPayload: 1024 * 1024 });
    const timer = setTimeout(() => {
      ws.terminate();
      reject(new Error(`the relay ${relayUrl} did not answer`));
    }, 15_000);
    ws.on("open", () => ws.send(JSON.stringify({ t: "code_get", id })));
    ws.on("message", (data) => {
      clearTimeout(timer);
      ws.close();
      let frame: ServerFrame;
      try {
        frame = ServerFrameSchema.parse(JSON.parse(String(data)));
      } catch {
        reject(new Error("unexpected answer from the relay"));
        return;
      }
      if (frame.t === "code") resolve(frame.box);
      else
        reject(new Error(frame.t === "error" ? frame.message : "unexpected answer from the relay"));
    });
    ws.on("error", (error) => {
      clearTimeout(timer);
      reject(new Error(`cannot reach the relay ${relayUrl}: ${error.message}`));
    });
  });
}
