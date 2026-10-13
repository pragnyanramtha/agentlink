import type {
  ShapeOutput,
  ZodRawShapeCompat,
} from "@modelcontextprotocol/sdk/server/zod-compat.js";
import { ApiError } from "../../cli/client.ts";

export type ToolResult = { content: { type: "text"; text: string }[]; isError?: boolean };

export const ok = (text: string): ToolResult => ({ content: [{ type: "text", text }] });
export const fail = (text: string): ToolResult => ({
  content: [{ type: "text", text }],
  isError: true,
});

/** A daemon request, starting the daemon first if needed. */
export type Call = <T>(
  method: string,
  path: string,
  body?: unknown,
  timeoutMs?: number,
) => Promise<T>;

export interface Tool<S extends ZodRawShapeCompat> {
  config: { title: string; description: string; inputSchema: S };
  run: (args: ShapeOutput<S>) => Promise<ToolResult>;
}

export const tool = <S extends ZodRawShapeCompat>(
  config: Tool<S>["config"],
  run: Tool<S>["run"],
): Tool<S> => ({ config, run });

/** Error text for an MCP caller: point at tools, not CLI commands. */
export function forMcp(message: string): string {
  return message
    .replace(
      /;?\s*\(?(?:see|run):? agentlink (peers|inbox|log|team)( --all)?\)?/g,
      "; call the $1 tool to see them",
    )
    .replace(
      /\(agentlink inbox and agentlink log show the ids you can use\)/,
      "(the inbox tool shows the ids you can use)",
    )
    .replace(
      /answer it with agentlink reply, or confirm with agentlink ack \S+/,
      'use the reply tool, or the ack tool with decision="processed"',
    )
    .replace(/agentlink (reply|ack|show|thread|todo) /g, "the $1 tool with ");
}

export const guard =
  <A>(fn: (args: A) => Promise<ToolResult>) =>
  async (args: A): Promise<ToolResult> => {
    try {
      return await fn(args);
    } catch (error) {
      // 423: paused, so this read shows nothing until the user resumes (not a failed call).
      if (error instanceof ApiError && error.status === 423) return ok(error.message);
      return fail(
        error instanceof ApiError
          ? `agentlink: ${forMcp(error.message)}`
          : `agentlink error: ${String(error)}`,
      );
    }
  };
