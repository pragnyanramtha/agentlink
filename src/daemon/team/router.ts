import type { RemoteRouter } from "../mailbox.ts";
import type { RelayClient } from "../relay-client.ts";
import type { TeamState } from "../team.ts";
import type { Receipt } from "./receipts.ts";

/** How the mailbox reaches teammates through `client`; undeliverable receipts go to `park`. */
export function remoteRouter(
  team: TeamState,
  client: RelayClient,
  park: (handle: string, r: Receipt) => void,
): RemoteRouter {
  return {
    teamName: team.teamName,
    selfHandle: team.handle,
    online: (handle) => client.members().some((m) => m.handle === handle && m.online),
    agentOnline: (handle, agent) =>
      client.members().some((m) => m.handle === handle && m.online) &&
      client
        .remoteAgents()
        .some(
          (r) =>
            r.member === handle && r.name === agent && (r.state === "busy" || r.state === "idle"),
        ),
    infoOf: (handle, agent) =>
      client.remoteAgents().find((r) => r.member === handle && r.name === agent),
    agentInfos: (handle) => client.remoteAgents().filter((a) => a.member === handle),
    connected: () => client.connected,
    handles: () => client.handles().filter((h) => h !== team.handle),
    aliasesOf: (handle, agent) =>
      client.remoteAgents().find((a) => a.member === handle && (a.aliases ?? []).includes(agent))
        ?.name,
    agentsOf: (handle) =>
      client
        .remoteAgents()
        .filter((a) => a.member === handle)
        .map((a) => a.name),
    deliver: (handle, envelope) => client.sendTo(handle, { kind: "envelope", envelope }),
    receipt: (handle, r) => {
      if (client.sendTo(handle, { kind: "receipt", ...r }) === 0) park(handle, r);
    },
  };
}
