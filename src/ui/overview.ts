// Web UI script, part 2: the Overview (what needs you, what each agent is on, recent
// conversations) and the canvas helpers the Graph shares.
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

// An agent on the graph: filled while online, a dashed outline when not, a ring while busy.
function agentDot(g, x, y, r, a) {
  const live = liveAgent(a);
  g.beginPath(); g.arc(x, y, r, 0, TAU);
  if (live) { g.fillStyle = PAL.h[toolOf(a)] || PAL.muted; g.fill(); }
  else { g.setLineDash([2, 2]); g.strokeStyle = PAL.muted; g.lineWidth = 1.25; g.stroke(); g.setLineDash([]); }
  if (a.state === "busy") { g.strokeStyle = PAL.accent; g.lineWidth = 1.75; g.beginPath(); g.arc(x, y, r + 3, 0, TAU); g.stroke(); }
  if (a.muted) { g.strokeStyle = PAL.danger; g.lineWidth = 1.5; g.beginPath(); g.moveTo(x - r - 3, y + r + 3); g.lineTo(x + r + 3, y - r - 3); g.stroke(); }
}

const KNOUN = { info: "an update", ask: "a question", request: "a request", handoff: "a handoff", review_request: "a review request", review_result: "a review", reply: "a reply", ack: "an acknowledgement" };
const STATE_WORD = { busy: "Working", idle: "Idle", offline: "Offline", stale: "Offline" };
function dur(ms) {
  const sec = Math.round(ms / 1000);
  if (sec < 60) return sec + "s";
  const m = Math.floor(sec / 60);
  return m < 60 ? m + "m " + (sec % 60) + "s" : Math.floor(m / 60) + "h " + (m % 60) + "m";
}
// How long answers take, from the replies loaded here: the median gap between a message and its reply.
function replyTime() {
  const gaps = [];
  for (const e of S.order) {
    const p = e.m.replyTo && S.msgs.get(e.m.replyTo);
    if (p) gaps.push(ts(e.m.createdAt) - ts(p.m.createdAt));
  }
  gaps.sort((a, b) => a - b);
  return gaps.length ? gaps[Math.floor(gaps.length / 2)] : null;
}
function lastOf(a) {
  const e = S.order.find((x) => involves(x, a.key));
  if (!e) return null;
  const out = keyOf(e.m.from) === a.key, to = recipients(e);
  return { e, out, peer: out ? (to.length ? nameOf(to[0]) + (to.length > 1 ? " +" + (to.length - 1) : "") : "nobody") : nameOf(e.m.from) };
}

function Overview() {
  const v = { visible: false, stale: true };
  const title = h("h1", "ov-title");
  const sub = h("p", "ov-sub");
  const needs = h("section", { class: "ov-sec", "aria-labelledby": "ov-need-h" });
  const agents = h("section", { class: "ov-sec", "aria-labelledby": "ov-ag-h" });
  const convs = h("section", { class: "ov-sec", "aria-labelledby": "ov-cv-h" });
  const head = h("header", "ov-head", h("div", "grow", title, sub),
    h("button", { class: "btn primary", type: "button", onclick: () => compose() }, icon("compose"), "New message"));
  v.el = h("div", "view", h("div", "page ov", head, needs, agents, convs));
  const secHead = (id, text, n, action) => h("div", "sec-h", h("h2", { id, text }), n != null ? h("span", "sec-n", String(n)) : null, h("span", "grow"), action || null);
  const link = (href, id, text) => h("a", { class: "sec-a", href, onclick: tabLink(id) }, text, icon("chev"));

  function waitingThreads() { return S.threads.filter((t) => threadState(t.thread, t).st === "waiting_on_you"); }
  function paintHead() {
    const live = S.agents.filter(liveAgent), held = S.held.length, waiting = waitingThreads().length, n = held + waiting;
    const ov = S.ov || {};
    title.textContent = ov.paused ? "Delivery is paused" : n ? (n === 1 ? "1 thing needs you" : n + " things need you") : "Nothing needs you";
    const hour = S.order.filter((e) => Date.now() - ts(e.m.createdAt) < 3600000).length;
    const people = uniq(["@" + S.you.handle, ...live.filter((a) => !a.local).map((a) => "@" + a.member)]);
    const rt = replyTime();
    sub.replaceChildren(plural(live.length, "agent") + " online for " + people.join(" and ") + ". " + plural(hour, "message") + " in the last hour" + (rt != null ? ", replies in about " + dur(rt) : "") + ".");
  }
  function paintNeeds() {
    const held = S.held, waiting = waitingThreads();
    if (!held.length && !waiting.length) { needs.hidden = true; return; }
    needs.hidden = false;
    const rows = [];
    for (const i of held) rows.push(h("li", "need",
      h("span", "need-k bad", "Held"),
      h("div", "need-b", h("div", "need-t", h("b", { text: nameOf(i.message.from) }), " wants to send " + (KNOUN[i.message.kind] || "a message") + " to ", h("b", { text: nameOf(i.delivery.to) })),
        h("p", "need-p", i.text || i.message.preview)),
      h("div", "need-a", h("button", { class: "btn sm", type: "button", onclick: () => decide(i, "deny") }, "Deny…"), h("button", { class: "btn sm primary", type: "button", onclick: () => decide(i, "approve") }, "Approve…"))));
    for (const t of waiting) rows.push(h("li", "need",
      h("span", "need-k warn", "Question"),
      h("div", "need-b", h("div", "need-t", h("b", { text: nameOf(t.lastFrom) }), " is waiting for your answer"), h("p", "need-p", t.subject || t.lastPreview)),
      h("div", "need-a", h("a", { class: "btn sm primary", href: hashFor("thread/" + t.thread), onclick: tabLink("thread/" + t.thread) }, icon("reply"), "Reply"))));
    needs.replaceChildren(secHead("ov-need-h", "Needs you", rows.length), h("ul", "needs", rows));
  }
  function card(a) {
    const last = lastOf(a), place = a.dir || a.project, since = a.stateAt ? ago(a.stateAt) : "";
    return h("li", null, h("a", { class: "agc" + (a.state === "busy" ? " busy" : ""), href: hashFor("agent/" + a.key), "data-nav": "", "data-key": "o" + a.key, onclick: tabLink("agent/" + a.key) },
      h("div", "agc-h", h("span", "agc-n trunc", a.local ? a.name : a.name.split("/").pop()),
        h("span", { class: "agc-s " + scls(a.state), title: since ? a.state + " since " + stamp(a.stateAt) : null }, stateDot(a.state), a.muted ? "Muted" : STATE_WORD[a.state] || a.state)),
      h("div", "agc-m trunc", [a.harness || a.tool, a.modelShort, place ? place + (a.branch ? " @ " + a.branch : "") : ""].filter(Boolean).join(" · ")),
      h("p", "agc-t" + (a.title ? "" : " none"), a.title || "No session title"),
      h("div", "agc-f", last ? [h("span", "trunc grow", h("span", "muted", (last.out ? "Sent " : "Got ") + (KNOUN[last.e.m.kind] || "a message") + (last.out ? " to " : " from ")), h("b", { text: last.peer })), h("span", "agc-w", ago(last.e.m.createdAt))]
        : h("span", "muted", "No messages yet"))));
  }
  function paintAgents() {
    const live = S.agents.filter(liveAgent);
    const groups = [{ name: "This machine", host: S.you.host, list: live.filter((a) => a.local) }];
    for (const hd of uniq(live.filter((a) => !a.local).map((a) => a.member)).filter(Boolean)) {
      const m = ((S.team && S.team.members) || []).find((x) => x.handle === hd);
      groups.push({ name: "@" + hd, host: m ? m.host : "", list: live.filter((a) => !a.local && a.member === hd) });
    }
    const order = (x, y) => (x.state === "busy") === (y.state === "busy") ? byName(x, y) : x.state === "busy" ? -1 : 1;
    agents.replaceChildren(secHead("ov-ag-h", "Agents", live.length, link("#/agents", "agents", "All agents")),
      ...groups.filter((g, i) => i === 0 || g.list.length).map((g) => h("div", "agg",
        groups.length > 1 ? h("h3", "agg-h", h("span", { text: g.name }), g.host ? h("span", "muted", g.host) : null) : null,
        g.list.length ? h("ul", "agcs", g.list.sort(order).map(card)) : empty("No agents running here", "Start a Claude Code, Codex or OpenCode session and it shows up here."))));
  }
  function paintConvs() {
    const list = S.threads.slice(0, 8);
    convs.replaceChildren(secHead("ov-cv-h", "Recent conversations", null, link("#/threads", "threads", "All conversations")),
      list.length ? h("ul", "cvs", list.map((t) => {
        const cs = threadState(t.thread, t), id = "thread/" + t.thread;
        return h("li", null, h("a", { class: "cv" + (t.unread ? " unread" : ""), href: hashFor(id), "data-nav": "", "data-key": "v" + t.thread, onclick: tabLink(id) },
          h("div", "cv-b", h("span", "cv-t trunc", t.subject || "(no text)"),
            h("span", "cv-m trunc", t.participants.slice(0, 3).map(nameOf).join(", ") + (t.participants.length > 3 ? " +" + (t.participants.length - 3) : "") + " · " + plural(t.messages, "message"))),
          statePill(cs), h("span", "cv-a", ago(t.lastAt))));
      })) : empty("No conversations yet", "When an agent, or you, sends a message, the conversation shows up here."));
  }
  function paint() { if (!v.visible) { v.stale = true; return; } v.stale = false; paintHead(); paintNeeds(); paintAgents(); paintConvs(); }
  const soon = debounce(paint, 200);
  v.show = () => { v.visible = true; if (v.stale) paint(); };
  v.hide = () => { v.visible = false; };
  v.onMessage = () => soon();
  v.onDelivery = () => soon();
  v.onAgents = () => soon();
  v.onHeld = () => soon();
  v.onCounts = () => soon();
  v.onThreads = () => soon();
  v.rebuild = () => soon();
  return v;
}
`;
