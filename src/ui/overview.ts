// Web UI script, part 2: the Overview (summary counts, the live activity feed, who is online)
// and the canvas helpers the Graph shares.
export const OVERVIEW = `
const MOTION = window.matchMedia("(prefers-reduced-motion: reduce)");
let PAL = { k: {}, h: {} };
let FONT = "sans-serif";
function readPalette() {
  const cs = getComputedStyle(document.documentElement);
  const v = (n) => cs.getPropertyValue(n).trim();
  PAL = { bg: v("--bg"), text: v("--text"), muted: v("--muted"), faint: v("--faint"), accent: v("--accent"), info: v("--info"), ok: v("--ok"), danger: v("--danger"), panel: v("--panel"), k: {}, h: {} };
  for (const k of KINDS) PAL.k[k] = v("--k-" + k);
  for (const t of HARNESS) PAL.h[t] = v("--h-" + t);
  FONT = v("--font-ui") || "sans-serif";
}
function rgba(hex, a) {
  const m = /^#?([0-9a-f]{6})$/i.exec(String(hex).trim());
  if (!m) return hex;
  const n = parseInt(m[1], 16);
  return "rgba(" + (n >> 16) + "," + ((n >> 8) & 255) + "," + (n & 255) + "," + a + ")";
}
const TAU = Math.PI * 2;
const byName = (a, b) => String(a.name).localeCompare(String(b.name));
const liveAgent = (a) => a.state === "busy" || a.state === "idle";
function sizeCanvas(cv, box) {
  const r = box.getBoundingClientRect();
  const dpr = Math.min(2, window.devicePixelRatio || 1);
  cv.width = Math.max(1, Math.round(r.width * dpr));
  cv.height = Math.max(1, Math.round(r.height * dpr));
  return { W: r.width, H: r.height, DPR: dpr };
}
const animOn = (v) => v.visible && !document.hidden && !MOTION.matches;
function frameLoop(v, draw) {
  let raf = 0, once = 0;
  const loop = (t) => { raf = 0; draw(t); if (animOn(v) || (v.busy && v.busy())) raf = requestAnimationFrame(loop); };
  return {
    kick() { if (!raf && v.visible && !document.hidden) raf = requestAnimationFrame(loop); },
    draw() { if (!once && v.visible) once = requestAnimationFrame((t) => { once = 0; draw(t); }); },
    stop() { cancelAnimationFrame(raf); cancelAnimationFrame(once); raf = 0; once = 0; },
  };
}
function pickSel(ev, sel) { if (ev.button || ev.ctrlKey || ev.metaKey || ev.shiftKey || ev.altKey) return; ev.preventDefault(); select(sel); }

// An agent on the graph: filled while online, a dashed outline when not, a ring while busy.
function agentDot(g, x, y, r, a) {
  const live = liveAgent(a);
  g.beginPath(); g.arc(x, y, r, 0, TAU);
  if (live) { g.fillStyle = PAL.h[toolOf(a)] || PAL.muted; g.fill(); }
  else { g.setLineDash([2, 2]); g.strokeStyle = PAL.muted; g.lineWidth = 1.25; g.stroke(); g.setLineDash([]); }
  if (a.state === "busy") { g.strokeStyle = PAL.accent; g.lineWidth = 1.75; g.beginPath(); g.arc(x, y, r + 3, 0, TAU); g.stroke(); }
  if (a.muted) { g.strokeStyle = PAL.danger; g.lineWidth = 1.5; g.beginPath(); g.moveTo(x - r - 3, y + r + 3); g.lineTo(x + r + 3, y - r - 3); g.stroke(); }
}

// One status per message, for every recipient together: the word and its tone.
const youOwe = (e) => ANSWERED.has(e.m.kind) && [...e.d.values()].some((d) => isYou(d.to) && OPEN_D.has(d.state));
function msgStatus(e) {
  const f = flight(e), ds = [...e.d.values()];
  if (f.held) return { text: "Held for approval", tone: "bad", open: true };
  if (f.diverted) return { text: "Not delivered", tone: "bad", open: false };
  if (youOwe(e)) return { text: "Waiting on you", tone: "warn", open: true };
  if (ds.some((d) => d.state === "replied")) return { text: "Replied", tone: "ok", open: false };
  if (ds.some((d) => d.state === "acked")) return { text: "Acknowledged", tone: "ok", open: false };
  const waits = ANSWERED.has(e.m.kind);
  if (waits && f.min >= 2) return { text: "Awaiting reply", tone: "info", open: true };
  if (f.min >= 3) return { text: "Read", tone: "", open: false };
  if (f.min >= 2) return { text: "Delivered", tone: "", open: false };
  return { text: f.min >= 1 ? "Sent" : "Queued", tone: "", open: waits };
}
const STATE_WORD = { busy: "Working", idle: "Idle", offline: "Offline", stale: "Offline" };
function avatar(addr) {
  const a = agentOf(addr);
  if (a) return glyph(a);
  return h("span", { class: "hg person", "aria-hidden": "true", text: String(nameOf(addr)).replace(/^@/, "").slice(0, 1).toUpperCase() || "?" });
}

function Overview() {
  const v = { visible: false, stale: true };
  let limit = 40, onlyOpen = false;
  const sub = h("span", "sub");
  const stats = h("div", { class: "stats", role: "group", "aria-label": "Summary" });
  const feed = h("ol", { class: "feed", "aria-label": "Recent messages" });
  const more = h("div", "feed-more");
  const seg = h("span");
  const agentsBox = h("div", "ov-agents-b");
  const head = h("div", "vh", h("h1", { text: "Overview" }), sub,
    h("div", "acts", h("button", { class: "btn primary sm", type: "button", onclick: () => compose() }, icon("compose"), "New message")));
  const feedBox = h("section", { class: "panel ov-feed", "aria-labelledby": "ov-feed-h" },
    h("header", "panel-h", h("h2", { id: "ov-feed-h", text: "Activity" }), h("span", "grow"), seg), feed, more);
  const agentsPanel = h("section", { class: "panel ov-agents", "aria-labelledby": "ov-ag-h" },
    h("header", "panel-h", h("h2", { id: "ov-ag-h", text: "Agents" }), h("span", "grow"), h("a", { class: "btn ghost sm", href: "#/agents", onclick: tabLink("agents") }, "View all")), agentsBox);
  v.el = h("div", "view", h("div", "page wide", head, stats, h("div", "ov-grid", feedBox, agentsPanel)));

  function stat(label, n, note, tone, go) {
    return h("button", { class: "stat" + (n && tone ? " " + tone : ""), type: "button", onclick: go },
      h("span", "stat-l", label), h("span", "stat-n", NF.format(n || 0)), h("span", "stat-s", note));
  }
  function paintStats() {
    const ov = S.ov || {}, live = S.agents.filter(liveAgent), busy = live.filter((a) => a.state === "busy").length;
    stats.replaceChildren(
      stat("Agents online", live.length, busy ? busy + " working now" : live.length ? "all idle" : "none running", "", () => openTab("agents")),
      stat("Waiting on you", ov.todo, ov.todo ? "questions to answer" : "nothing to answer", "warn", () => { PREFS.threadsOpen = true; savePrefs(); openTab("threads"); const tv = views.get("threads"); if (tv) tv.refresh(); }),
      stat("Unread", ov.unread, ov.unread ? "messages for you" : "all caught up", "info", () => { PREFS.threadsOpen = false; savePrefs(); openTab("threads"); }),
      stat("Held for approval", ov.held, ov.held ? "need your decision" : "nothing held", "bad", () => openTab("approvals")));
    const machines = 1 + uniq(S.agents.filter((a) => !a.local && liveAgent(a)).map((a) => a.member)).length;
    sub.textContent = ov.paused ? "Delivery is paused" : plural(live.length, "agent") + " online on " + plural(machines, "machine");
  }
  function row(e) {
    const st = msgStatus(e), to = recipients(e), id = e.m.id;
    const toTxt = to.length ? to.slice(0, 2).map(nameOf).join(", ") + (to.length > 2 ? " +" + (to.length - 2) : "") : "nobody yet";
    const a = h("a", { class: "fr", href: "#/thread/" + encodeURIComponent(e.m.thread), "data-nav": "", "data-key": "f" + id,
      "aria-label": klabel(e.m.kind) + " from " + nameOf(e.m.from) + " to " + toTxt + ", " + st.text + ": " + e.m.preview,
      onclick: (ev) => pickSel(ev, { t: "m", id }), ondblclick: () => openTab("thread/" + e.m.thread) },
      avatar(e.m.from),
      h("span", "fr-b",
        h("span", "fr-t", h("b", { text: nameOf(e.m.from) }), h("span", "muted", "to"), h("span", "trunc", toTxt), kindCode(e.m.kind)),
        h("span", "fr-p", e.m.preview || "(no text)")),
      h("span", "fr-m", h("span", "fs " + st.tone, st.text), timeEl(e.m.createdAt)));
    const li = h("li", { class: "fi" + (S.sel && S.sel.id === id ? " sel" : ""), "data-id": id }, a);
    if (st.text === "Held for approval") li.append(h("button", { class: "btn sm", type: "button", onclick: () => reviewHeld(id) }, "Review"));
    return li;
  }
  function paintFeed() {
    seg.replaceChildren(segBtns("Show", [["All", false], ["Needs an answer", true]], onlyOpen, (val) => { onlyOpen = val; limit = 40; paintFeed(); }));
    const list = onlyOpen ? S.order.filter((e) => msgStatus(e).open) : S.order;
    const fk = feed.contains(document.activeElement) ? document.activeElement.getAttribute("data-key") : null;
    feed.replaceChildren(...list.slice(0, limit).map(row));
    if (!list.length) feed.append(h("li", "feed-empty", empty(onlyOpen ? "Nothing needs an answer" : "No messages yet", onlyOpen ? "Questions and requests that are still open show up here." : "Messages between your agents appear here as they are sent.")));
    more.replaceChildren(list.length > limit ? h("button", { class: "btn ghost sm", type: "button", onclick: () => { limit += 40; paintFeed(); } }, "Show more") : "");
    if (fk) { const el = feed.querySelector('[data-key="' + CSS.escape(fk) + '"]'); if (el) el.focus({ preventScroll: true }); }
  }
  function paintAgents() {
    const groups = [{ name: "This machine", host: S.you.host, list: S.agents.filter((a) => a.local && liveAgent(a)) }];
    for (const hd of uniq(S.agents.filter((a) => !a.local && liveAgent(a)).map((a) => a.member)).filter(Boolean)) {
      const m = ((S.team && S.team.members) || []).find((x) => x.handle === hd);
      groups.push({ name: "@" + hd, host: m ? m.host : "", list: S.agents.filter((a) => !a.local && a.member === hd && liveAgent(a)) });
    }
    agentsBox.replaceChildren(...groups.map((g) => h("div", "ag-g",
      h("div", "ag-h", h("span", { text: g.name }), g.host ? h("span", "muted trunc", g.host) : null, h("span", "grow"), h("span", "muted", String(g.list.length))),
      g.list.length ? h("ul", "ag-l", g.list.sort(byName).map((a) => h("li", null, h("a", { class: "ag", href: hashFor("agent/" + a.key), "data-nav": "", "data-key": "o" + a.key, title: a.identity || a.short,
        onclick: (ev) => { if (ev.button === 0 && !ev.ctrlKey && !ev.metaKey && !ev.shiftKey && !ev.altKey) { ev.preventDefault(); openTab("agent/" + a.key); } } },
        stateDot(a.state), h("span", "trunc ag-n", a.local ? a.name : a.name.split("/").pop()), h("span", "muted trunc grow", a.modelShort || a.harness || ""),
        h("span", "ag-s " + scls(a.state), a.muted ? "Muted" : STATE_WORD[a.state] || a.state)))))
        : h("p", "side-empty", "No agents running"))));
  }
  function paint() { if (!v.visible) { v.stale = true; return; } v.stale = false; paintStats(); paintFeed(); paintAgents(); }
  const soon = debounce(paint, 150);
  v.show = () => { v.visible = true; if (v.stale) paint(); };
  v.hide = () => { v.visible = false; };
  v.onSel = () => { $$(".fi", feed).forEach((li) => li.classList.toggle("sel", !!S.sel && S.sel.id === li.getAttribute("data-id"))); };
  v.onMessage = () => soon();
  v.onDelivery = () => soon();
  v.onAgents = () => soon();
  v.onHeld = () => soon();
  v.onCounts = () => { if (v.visible) paintStats(); };
  v.rebuild = () => soon();
  return v;
}
`;
