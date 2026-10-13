import { AddrSchema, textOf } from "../../core/envelope.ts";
import { AgentLinkError, invalid, notFound } from "../../core/errors.ts";
import { safeField } from "../../core/sanitize.ts";
import { type DaemonContext, iso } from "../context.ts";
import type { Mailbox } from "../mailbox.ts";
import type { Registry } from "../registry.ts";
import { searchDoc } from "../store/search.ts";
import type { MessageRow } from "../types.ts";
import { EXPECTING, localHold, taken } from "./shared.ts";
import type {
  InboxTarget,
  MessageFilter,
  SearchRow,
  ThreadStatus,
  ThreadSummary,
} from "./types.ts";

/** Finding past messages and conversations, only ever the ones a viewer may see. */
export class History {
  readonly #ctx: DaemonContext;
  readonly #registry: Registry;
  readonly #box: Mailbox;

  constructor(ctx: DaemonContext, registry: Registry, box: Mailbox) {
    this.#ctx = ctx;
    this.#registry = registry;
    this.#box = box;
  }

  /** With a `viewer`, messages it may not see don't exist (same error as an unknown id). */
  resolveMessage(idOrPrefix: string, viewer?: InboxTarget): MessageRow {
    const key = idOrPrefix.trim().toUpperCase();
    const [vis, vp]: [string, string[]] = viewer ? this.visibleSql(viewer) : ["1", []];
    const exact = this.#ctx.store.get<MessageRow>(
      `SELECT m.* FROM messages m WHERE m.id = ? AND ${vis}`,
      key,
      ...vp,
    );
    if (exact) return exact;
    if (key.length < 4)
      throw invalid(`"${idOrPrefix}" is too short; use at least 4 characters of the message id`);
    const rows = this.#ctx.store.all<MessageRow>(
      `SELECT m.* FROM messages m WHERE m.id LIKE ? AND ${vis} ORDER BY m.id DESC LIMIT 2`,
      `${key}%`,
      ...vp,
    );
    if (rows.length === 0) {
      throw new AgentLinkError(
        "not_found",
        `no message "${idOrPrefix}" here (agentlink inbox and agentlink log show the ids you can use)`,
        404,
      );
    }
    if (rows.length > 1) {
      throw invalid(`"${idOrPrefix}" matches several messages; use more characters of the id`);
    }
    return rows[0] as MessageRow;
  }

  /**
   * A thread id, or the id (or unique prefix) of any message in the thread. With a `viewer`, only
   * threads in which it can see a message exist.
   */
  resolveThread(idOrPrefix: string, viewer?: InboxTarget): string {
    const key = idOrPrefix.trim().toUpperCase();
    const [vis, vp]: [string, string[]] = viewer ? this.visibleSql(viewer) : ["1", []];
    const direct = this.#ctx.store.get<{ thread_id: string }>(
      `SELECT m.thread_id FROM messages m WHERE (m.thread_id = ? OR m.id = ?) AND ${vis} LIMIT 1`,
      key,
      key,
      ...vp,
    );
    if (direct) return direct.thread_id;
    if (key.length < 4)
      throw invalid(`"${idOrPrefix}" is too short; use at least 4 characters of the id`);
    const rows = this.#ctx.store.all<{ thread_id: string }>(
      `SELECT DISTINCT m.thread_id FROM messages m WHERE (m.thread_id LIKE ? OR m.id LIKE ?) AND ${vis} LIMIT 2`,
      `${key}%`,
      `${key}%`,
      ...vp,
    );
    if (rows.length === 0) throw notFound(`thread or message "${idOrPrefix}"`);
    if (rows.length > 1)
      throw invalid(`"${idOrPrefix}" matches several threads; use more characters`);
    return (rows[0] as { thread_id: string }).thread_id;
  }

  /** visibleTo as SQL over messages aliased `a` (+: find deliveries by message, not by agent). */
  visibleSql(viewer: InboxTarget, a = "m"): [string, string[]] {
    if (!("agent" in viewer)) return ["1", []];
    return [
      `(${a}.from_agent_id = ? OR EXISTS (SELECT 1 FROM deliveries vd WHERE vd.message_id = ${a}.id AND +vd.to_agent_id = ? AND vd.state NOT IN ('held','refused')))`,
      [viewer.agent.id, viewer.agent.id],
    ];
  }

  index(id: string): void {
    if (!this.#box.fts) return;
    const m = this.#ctx.store.get<MessageRow>(
      "SELECT from_addr, envelope FROM messages WHERE id = ?",
      id,
    );
    if (!m) return;
    const doc = searchDoc(
      m.from_addr,
      m.envelope,
      this.#box.deliveriesOf(id).map((d) => d.to_addr),
    );
    this.#ctx.store.run(
      "INSERT INTO messages_fts (id, body, names, addrs) VALUES (?, ?, ?, ?)",
      id,
      doc.body,
      doc.names,
      doc.addrs,
    );
  }

  /** An address as typed ("alpha", "me/alpha", "@bob", a renamed agent's old name). */
  #addrKey(input: string): { addr: string; agentId: string | null } {
    const handle = this.#box.handle;
    let addr = input.trim().toLowerCase();
    if (addr.startsWith(`${handle}/`)) addr = addr.slice(handle.length + 1);
    const agent =
      addr.includes("/") || addr.startsWith("@")
        ? undefined
        : this.#registry.resolveName(addr)?.agent;
    if (!agent && addr === handle) addr = `@${addr}`;
    return { addr, agentId: agent?.id ?? null };
  }

  #filterSql(viewer: InboxTarget, f: MessageFilter): [string, (string | null)[]] {
    const [vis, params] = this.visibleSql(viewer);
    const where: string[] = [vis];
    const out: (string | null)[] = [...params];
    const add = (sql: string, ...p: (string | null)[]) => {
      where.push(sql);
      out.push(...p);
    };
    if (f.from) {
      const k = this.#addrKey(f.from);
      add("(m.from_addr = ? OR m.from_agent_id = ?)", k.addr, k.agentId);
    }
    if (f.mine) {
      if ("agent" in viewer) add("m.from_agent_id = ?", viewer.agent.id);
      else add("(m.from_agent_id IS NULL AND m.from_addr = ?)", `@${this.#box.handle}`);
    }
    if (f.to) {
      const k = this.#addrKey(f.to);
      add(
        "EXISTS (SELECT 1 FROM deliveries fd WHERE fd.message_id = m.id AND (fd.to_addr = ? OR fd.to_agent_id = ?))",
        k.addr,
        k.agentId,
      );
    }
    if (f.kinds?.length) add(`m.kind IN (${f.kinds.map(() => "?").join(",")})`, ...f.kinds);
    if (f.since) add("m.created_at >= ?", f.since);
    if (f.until) add("m.created_at <= ?", f.until);
    if (f.thread) add("m.thread_id = ?", f.thread);
    if (f.repo) {
      add(
        `(instr(lower(coalesce(json_extract(m.envelope, '$.meta.repo'), '')), lower(?)) > 0
          OR m.from_agent_id IN (SELECT id FROM agents WHERE instr(lower(coalesce(repo_root, '') || ' ' || coalesce(repo_remote, '')), lower(?)) > 0))`,
        f.repo,
        f.repo,
      );
    }
    return [where.join(" AND "), out];
  }

  /** The newest `limit` messages matching `f` that `viewer` may see, oldest first. */
  history(viewer: InboxTarget, f: MessageFilter, limit: number): MessageRow[] {
    const [where, params] = this.#filterSql(viewer, f);
    return this.#ctx.store
      .all<MessageRow>(
        `SELECT m.* FROM messages m WHERE ${where} ORDER BY m.created_at DESC, m.id DESC LIMIT ?`,
        ...params,
        limit,
      )
      .reverse();
  }

  /**
   * Compact search hits, newest first. `q` is plain words (all must match, as prefixes); no
   * query syntax reaches FTS5. Without `q`, lists what the filters match.
   */
  search(
    viewer: InboxTarget,
    f: MessageFilter,
    q: string | undefined,
    limit: number,
    offset: number,
  ): SearchRow[] {
    const { store } = this.#ctx;
    const [where, params] = this.#filterSql(viewer, f);
    const tail = "ORDER BY m.created_at DESC, m.id DESC LIMIT ? OFFSET ?";
    const text = q?.trim() ?? "";
    let words: string[] = [];
    let rows: (MessageRow & { snip?: string | null })[];
    if (!text) {
      rows = store.all(
        `SELECT m.* FROM messages m WHERE ${where} ${tail}`,
        ...params,
        limit,
        offset,
      );
    } else if (this.#box.fts) {
      words = (text.match(/[\p{L}\p{N}\p{M}]+/gu) ?? []).slice(0, 16).map((w) => w.slice(0, 64));
      if (words.length === 0) return [];
      try {
        rows = store.all(
          `SELECT m.*, snippet(messages_fts, 1, '«', '»', '…', 16) AS snip
           FROM messages_fts JOIN messages m ON m.id = messages_fts.id
           WHERE messages_fts MATCH ? AND ${where} ${tail}`,
          words.map((w) => `"${w}"*`).join(" "),
          ...params,
          limit,
          offset,
        );
      } catch (error) {
        throw invalid(`cannot search for that (${(error as Error).message})`);
      }
    } else {
      words = text.split(/\s+/).slice(0, 16);
      const like = (w: string) => `%${w.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;
      rows = store.all(
        `SELECT m.* FROM messages m WHERE ${words.map(() => "(m.preview LIKE ? ESCAPE '\\' OR m.envelope LIKE ? ESCAPE '\\')").join(" AND ")}
           AND ${where} ${tail}`,
        ...words.flatMap((w) => [like(w), like(w)]),
        ...params,
        limit,
        offset,
      );
    }
    return rows.map((m) => {
      const env = this.#box.envelopeOf(m);
      const full = textOf(env);
      return {
        id: m.id,
        thread: m.thread_id,
        kind: m.kind,
        from: m.from_addr,
        to: this.#box.participants(env).filter((p) => p !== m.from_addr),
        createdAt: m.created_at,
        snippet: safeField(m.snip || highlight(full, words) || m.preview, 300) ?? "",
        tokens: Math.ceil(full.length / 4),
      };
    });
  }

  /** Conversations by last activity, built only from messages `viewer` may see. */
  threads(
    viewer: InboxTarget,
    opts: { limit: number; offset: number; with?: string; open?: boolean },
  ): (ThreadSummary & ThreadStatus)[] {
    const { store } = this.#ctx;
    const agentId = "agent" in viewer ? viewer.agent.id : null;
    // Unary + keeps SQLite on the per-thread/per-message indexes instead of scanning every
    // delivery or message of the caller once per thread.
    const toMe = (a: string) =>
      agentId ? `+${a}.to_agent_id = ?` : `+${a}.to_agent_id IS NULL AND ${a}.to_addr = ?`;
    const me = agentId ?? `@${this.#box.handle}`;
    const byMe = agentId ? "+q.from_agent_id = ?" : "+q.from_agent_id IS NULL AND q.from_addr = ?";
    const [vis, visParams] = this.visibleSql(viewer);
    const params: (string | number | null)[] = [me, me, me, ...visParams];
    let having = "";
    if (opts.with) {
      const k = this.#addrKey(opts.with);
      having = `HAVING SUM(m.from_addr = ? OR m.from_agent_id = ? OR EXISTS (SELECT 1 FROM deliveries wd
        WHERE wd.message_id = m.id AND (wd.to_addr = ? OR wd.to_agent_id = ?))) > 0`;
      params.push(k.addr, k.agentId, k.addr, k.agentId);
    }
    // Without the open filter, only the page's threads get the per-thread subqueries.
    const order = "ORDER BY last_at DESC, thread DESC";
    const page = `${order} LIMIT ? OFFSET ?`;
    // Open: an ask/request/handoff/review the caller still has to answer (yours), or still
    // waits on (theirs).
    const rows = store.all<{
      thread: string;
      n: number;
      last_at: string;
      yours: number;
      theirs: number;
      unread: number;
    }>(
      `SELECT * FROM (
         SELECT t.*,
           EXISTS (SELECT 1 FROM messages q JOIN deliveries d ON d.message_id = q.id
             WHERE q.thread_id = t.thread AND q.kind IN ${EXPECTING}
               AND ${toMe("d")} AND +d.state IN ('queued','delivered','seen') AND NOT ${taken("q")}) AS yours,
           EXISTS (SELECT 1 FROM messages q JOIN deliveries d ON d.message_id = q.id
             WHERE q.thread_id = t.thread AND q.kind IN ${EXPECTING}
               AND ${byMe} AND +d.state IN ('queued','sent','held','delivered','seen')
               AND NOT EXISTS (SELECT 1 FROM deliveries x WHERE x.message_id = q.id AND x.state IN ('replied','acked'))
               AND NOT ${taken("q")}
           ) AS theirs,
           (SELECT COUNT(*) FROM messages um JOIN deliveries u ON u.message_id = um.id
             WHERE um.thread_id = t.thread AND ${toMe("u")} AND +u.state IN ('queued','delivered')) AS unread
         FROM (
           SELECT m.thread_id AS thread, COUNT(*) AS n, MAX(m.created_at) AS last_at
           FROM messages m WHERE ${vis} GROUP BY m.thread_id ${having} ${opts.open ? "" : page}
         ) t
       ) ${opts.open ? `WHERE yours = 1 OR theirs = 1 ${page}` : order}`,
      ...params,
      opts.limit,
      opts.offset,
    );
    const edge = (dir: "" | " DESC", thread: string) =>
      store.get<{ preview: string; from_addr: string }>(
        `SELECT m.preview, m.from_addr FROM messages m WHERE m.thread_id = ? AND ${vis}
         ORDER BY m.created_at${dir}, m.id${dir} LIMIT 1`,
        thread,
        ...visParams,
      ) as { preview: string; from_addr: string };
    return rows.map((r) => {
      const first = edge("", r.thread);
      const last = edge(" DESC", r.thread);
      // Distinct sender/recipient sets in order of first appearance: the same participants, in
      // the same order, as walking every message, without loading each one into JS.
      const parties = store.all<{ p: string }>(
        `SELECT p FROM (
           SELECT json_extract(m.envelope, '$.from', '$.to') AS p,
             ROW_NUMBER() OVER (ORDER BY m.created_at, m.id) AS seq
           FROM messages m WHERE m.thread_id = ? AND ${vis}
         ) GROUP BY p ORDER BY MIN(seq)`,
        r.thread,
        ...visParams,
      );
      return {
        thread: r.thread,
        subject: first.preview,
        participants: [
          ...new Set(
            parties.flatMap(({ p }) => {
              const [from, to] = JSON.parse(p) as [unknown, unknown[]];
              return this.#box.participants({
                from: AddrSchema.parse(from),
                to: to.map((a) => AddrSchema.parse(a)),
              });
            }),
          ),
        ],
        messages: r.n,
        lastAt: r.last_at,
        lastFrom: last.from_addr,
        lastPreview: last.preview,
        open: r.yours === 1 || r.theirs === 1,
        needsAnswer: r.yours === 1,
        waiting: r.theirs === 1,
        unread: r.unread,
        ...this.#box.threadStatus(r.thread, viewer),
      };
    });
  }

  /** Who still owes answers in a thread and what is held, from the messages `viewer` sees. */
  threadStatus(threadId: string, viewer: InboxTarget): ThreadStatus {
    const [vis, visParams] = this.visibleSql(viewer, "q");
    const rows = this.#ctx.store.all<{
      to_addr: string;
      to_agent_id: string | null;
      state: string;
      here: number;
    }>(
      `SELECT d.to_addr, d.to_agent_id, d.state, ${localHold("d")} AS here FROM messages q JOIN deliveries d ON d.message_id = q.id
       WHERE q.thread_id = ? AND ${vis} AND ((d.state = 'held' AND ${localHold("d")})
         OR (q.kind IN ${EXPECTING} AND d.state IN ('queued','sent','held','delivered','seen') AND NOT ${taken("q")}))
       ORDER BY q.created_at, q.id, d.id`,
      threadId,
      ...visParams,
    );
    // A hold on a teammate's machine is theirs to decide; here it still owes an answer.
    const isHeld = (d: { state: string; here: number }) => d.state === "held" && d.here === 1;
    const held = rows.filter(isHeld).length;
    const owing = rows.filter((d) => !isHeld(d));
    const awaiting = [...new Set(owing.map((d) => d.to_addr))];
    const you = owing.some((d) =>
      "agent" in viewer
        ? d.to_agent_id === viewer.agent.id
        : d.to_agent_id === null && d.to_addr === `@${this.#box.handle}`,
    );
    const state = held
      ? "held"
      : you
        ? "waiting_on_you"
        : awaiting.length
          ? "awaiting"
          : "answered";
    return { state, awaiting, held };
  }

  /**
   * Deletes messages older than `olderThanMs` whose every delivery is finished: read (and, for
   * asks/requests/handoffs/reviews, answered), refused, expired or failed. Never unread, held,
   * queued or in-flight mail, nor a message someone is blocked waiting on.
   */
  prune(
    olderThanMs: number,
    dryRun = false,
  ): {
    dryRun: boolean;
    cutoff: string;
    messages: number;
    deliveries: number;
    threads: number;
    kept: number;
  } {
    this.#box.expireSweep();
    const { store } = this.#ctx;
    const cutoff = iso(new Date(this.#ctx.now().getTime() - olderThanMs));
    const old = store.all<{ id: string; thread_id: string; busy: number }>(
      `SELECT m.id, m.thread_id, EXISTS (SELECT 1 FROM deliveries d WHERE d.message_id = m.id AND (
         d.state NOT IN ('seen','acked','replied','refused','expired','failed')
         OR (d.state = 'seen' AND m.kind IN ${EXPECTING} AND NOT ${taken("m")}))) AS busy
       FROM messages m WHERE m.created_at < ?`,
      cutoff,
    );
    const doomed = old.filter((r) => !r.busy && !this.#box.hasReplyWaiter(r.id));
    const perThread = new Map<string, number>();
    for (const r of doomed) perThread.set(r.thread_id, (perThread.get(r.thread_id) ?? 0) + 1);
    const emptied = [...perThread].filter(
      ([thread, n]) =>
        store.get<{ n: number }>("SELECT COUNT(*) AS n FROM messages WHERE thread_id = ?", thread)
          ?.n === n,
    );
    let deliveries = 0;
    store.tx(() => {
      for (let i = 0; i < doomed.length; i += 500) {
        const ids = doomed.slice(i, i + 500).map((r) => r.id);
        const marks = ids.map(() => "?").join(",");
        deliveries +=
          store.get<{ n: number }>(
            `SELECT COUNT(*) AS n FROM deliveries WHERE message_id IN (${marks})`,
            ...ids,
          )?.n ?? 0;
        if (dryRun) continue;
        if (this.#box.fts) store.run(`DELETE FROM messages_fts WHERE id IN (${marks})`, ...ids);
        store.run(`DELETE FROM deliveries WHERE message_id IN (${marks})`, ...ids);
        store.run(`DELETE FROM messages WHERE id IN (${marks})`, ...ids);
      }
      if (!dryRun) {
        for (const [thread] of emptied)
          store.run("DELETE FROM thread_state WHERE thread_id = ?", thread);
      }
    });
    if (!dryRun && doomed.length) {
      this.#ctx.events.publish({
        type: "notice",
        level: "info",
        text: `agentlink pruned ${doomed.length} old message${doomed.length === 1 ? "" : "s"}`,
      });
    }
    return {
      dryRun,
      cutoff,
      messages: doomed.length,
      deliveries,
      threads: emptied.length,
      kept: old.length - doomed.length,
    };
  }
}

/** A one-line window around the first of `words` found in `text`, marked «like this». */
function highlight(text: string, words: string[]): string | undefined {
  const flat = text.replace(/\s+/g, " ");
  const lower = flat.toLowerCase();
  for (const w of words) {
    const i = w ? lower.indexOf(w.toLowerCase()) : -1;
    if (i < 0) continue;
    const start = Math.max(0, i - 60);
    const end = i + w.length;
    return `${start > 0 ? "…" : ""}${flat.slice(start, i)}«${flat.slice(i, end)}»${flat.slice(end, end + 100)}${end + 100 < flat.length ? "…" : ""}`;
  }
  return undefined;
}
