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

// Who talked to whom: agents and people on one ellipse, grouped by machine, with a curved link
// for each pair (thicker for more messages). Hover lights a node's links; a click opens it.
function Net(onPick) {
  const canvas = h("canvas", { role: "img", "aria-label": "Network of agents and the messages between them" });
  const tip = h("div", { class: "net-tip", hidden: true, "aria-hidden": "true" });
  const box = h("div", "net-c", canvas, tip);
  const ctx = canvas.getContext("2d");
  const n = { el: box, nodes: [], edges: [], span: "" };
  let W = 0, H = 0, DPR = 1, hover = null;
  const label = (a) => (a.local ? a.name : a.name.split("/").pop());
  n.build = () => {
    const now = Date.now();
    let msgs = S.order.filter((e) => now - ts(e.m.createdAt) < 3600000);
    n.span = "in the last hour";
    if (msgs.length < 6) { msgs = S.order.slice(0, 150); n.span = "in recent messages"; }
    const map = new Map();
    const add = (k, spec) => { if (!map.has(k)) map.set(k, Object.assign({ key: k, deg: 0 }, spec)); return map.get(k); };
    const ofAgent = (a) => add(a.key, { a, label: label(a), grp: a.local ? "" : a.member || "" });
    for (const a of S.agents) if (liveAgent(a)) ofAgent(a);
    const nodeOf = (addr) => {
      const a = agentOf(addr);
      if (a) return ofAgent(a);
      const s = String(addr);
      return add(s, { person: true, label: s, grp: isYou(s) ? "" : s.replace(/^@/, "").split("/")[0] });
    };
    const E = new Map();
    for (const e of msgs) {
      const f = nodeOf(e.m.from);
      for (const to of recipients(e)) {
        const t = nodeOf(to);
        if (t === f) continue;
        const k = [f.key, t.key].sort().join("|");
        const x = E.get(k) || { a: f.key, b: t.key, w: 0 };
        x.w++; E.set(k, x); f.deg++; t.deg++;
      }
    }
    const rank = (x) => (x.person ? 0 : 1);
    n.nodes = [...map.values()].sort((x, y) => (x.grp === y.grp ? rank(x) - rank(y) || String(x.label).localeCompare(String(y.label)) : x.grp === "" ? -1 : y.grp === "" ? 1 : x.grp.localeCompare(y.grp)));
    n.edges = [...E.values()].sort((x, y) => y.w - x.w);
    n.msgs = msgs.length;
    place(); n.draw();
  };
  function place() {
    const list = n.nodes, groups = uniq(list.map((x) => x.grp)), slots = list.length + (groups.length > 1 ? groups.length : 0);
    const cx = W / 2, cy = H / 2, rx = Math.max(60, W / 2 - 130), ry = Math.max(50, H / 2 - 34);
    let slot = 0, prev = null;
    for (const x of list) {
      if (prev !== null && x.grp !== prev) slot++;
      prev = x.grp;
      const t = -Math.PI / 2 + (slot / Math.max(1, slots)) * TAU;
      x.c = Math.cos(t); x.s = Math.sin(t); x.x = cx + x.c * rx; x.y = cy + x.s * ry;
      slot++;
    }
    n.cx = cx; n.cy = cy;
  }
  n.resize = () => { const s = sizeCanvas(canvas, box); W = s.W; H = s.H; DPR = s.DPR; place(); n.draw(); };
  n.draw = () => {
    if (!W) return;
    ctx.setTransform(DPR, 0, 0, DPR, 0, 0);
    ctx.clearRect(0, 0, W, H);
    const byKey = new Map(n.nodes.map((x) => [x.key, x])), max = Math.max(1, ...n.edges.map((e) => e.w));
    const near = hover ? new Set([hover, ...n.edges.filter((e) => e.a === hover || e.b === hover).flatMap((e) => [e.a, e.b])]) : null;
    for (const e of n.edges.slice().reverse()) {
      const p = byKey.get(e.a), q = byKey.get(e.b);
      if (!p || !q) continue;
      const lit = hover && (e.a === hover || e.b === hover);
      const mx = (p.x + q.x) / 2, my = (p.y + q.y) / 2, kx = mx + (n.cx - mx) * 0.6, ky = my + (n.cy - my) * 0.6;
      ctx.strokeStyle = lit ? PAL.accent : hover ? rgba(PAL.muted, 0.08) : rgba(PAL.accent, 0.14 + 0.46 * (e.w / max));
      ctx.lineWidth = 0.8 + 2.6 * (e.w / max);
      ctx.beginPath(); ctx.moveTo(p.x, p.y); ctx.quadraticCurveTo(kx, ky, q.x, q.y); ctx.stroke();
    }
    ctx.font = "500 12px " + FONT; ctx.textBaseline = "middle";
    for (const x of n.nodes) {
      const dim = near && !near.has(x.key), r = 3.5 + Math.min(4, x.deg / 4);
      ctx.globalAlpha = dim ? 0.25 : 1;
      if (x.person) { ctx.fillStyle = PAL.info; ctx.beginPath(); ctx.moveTo(x.x, x.y - r - 1); ctx.lineTo(x.x + r + 1, x.y); ctx.lineTo(x.x, x.y + r + 1); ctx.lineTo(x.x - r - 1, x.y); ctx.closePath(); ctx.fill(); }
      else {
        if (x.a.state === "busy") { ctx.fillStyle = rgba(PAL.accent, 0.14); ctx.beginPath(); ctx.arc(x.x, x.y, r + 9, 0, TAU); ctx.fill(); }
        ctx.beginPath(); ctx.arc(x.x, x.y, r, 0, TAU);
        if (liveAgent(x.a)) { ctx.fillStyle = x.grp ? PAL.muted : PAL.text; ctx.fill(); }
        else { ctx.setLineDash([2, 2]); ctx.strokeStyle = PAL.muted; ctx.lineWidth = 1.2; ctx.stroke(); ctx.setLineDash([]); }
        if (x.a.state === "busy") { ctx.strokeStyle = PAL.accent; ctx.lineWidth = 1.5; ctx.beginPath(); ctx.arc(x.x, x.y, r + 3.5, 0, TAU); ctx.stroke(); }
      }
      const off = r + 9, al = x.c > 0.25 ? "left" : x.c < -0.25 ? "right" : "center";
      ctx.textAlign = al;
      ctx.fillStyle = hover === x.key ? PAL.text : x.grp ? PAL.faint : PAL.muted;
      ctx.fillText(x.label, x.x + x.c * off, x.y + x.s * off + (al === "center" ? x.s * 4 : 0));
    }
    ctx.globalAlpha = 1;
  };
  function pick(ev) {
    const r = canvas.getBoundingClientRect(), px = ev.clientX - r.left, py = ev.clientY - r.top;
    let best = null, bd = 16 * 16;
    for (const x of n.nodes) { const d = (x.x - px) ** 2 + (x.y - py) ** 2; if (d < bd) { bd = d; best = x; } }
    return { x: best, px, py };
  }
  canvas.addEventListener("pointermove", (ev) => {
    const p = pick(ev), k = p.x ? p.x.key : null;
    if (k !== hover) { hover = k; canvas.style.cursor = p.x && p.x.a ? "pointer" : ""; n.draw(); }
    if (!p.x) { tip.hidden = true; return; }
    const links = n.edges.filter((e) => e.a === k || e.b === k), msgs = links.reduce((s, e) => s + e.w, 0);
    tip.replaceChildren(h("b", { text: p.x.a ? p.x.a.short : p.x.label }), h("span", { text: p.x.a ? identityOf(p.x.a) : p.x.person ? "Person" : "" }), h("span", { text: plural(links.length, "link") + ", " + plural(msgs, "message") }));
    tip.hidden = false;
    tip.style.transform = "translate(" + Math.round(clamp(p.px + 14, 6, W - tip.offsetWidth - 6)) + "px," + Math.round(clamp(p.py + 14, 6, H - tip.offsetHeight - 6)) + "px)";
  });
  canvas.addEventListener("pointerleave", () => { hover = null; tip.hidden = true; n.draw(); });
  canvas.addEventListener("click", (ev) => { const p = pick(ev); if (p.x && p.x.a) onPick(p.x.a); });
  return n;
}
function spark(counts) {
  const svg = document.createElementNS(SVGNS, "svg"), max = Math.max(1, ...counts), w = 8, gap = 4;
  svg.setAttribute("viewBox", "0 0 " + (counts.length * (w + gap) - gap) + " 40");
  svg.setAttribute("class", "spark"); svg.setAttribute("aria-hidden", "true"); svg.setAttribute("preserveAspectRatio", "none");
  counts.forEach((c, i) => {
    const r = document.createElementNS(SVGNS, "rect"), bh = c ? Math.max(3, (c / max) * 40) : 2;
    r.setAttribute("x", String(i * (w + gap))); r.setAttribute("y", String(40 - bh)); r.setAttribute("width", String(w)); r.setAttribute("height", String(bh)); r.setAttribute("rx", "2");
    r.setAttribute("class", c ? "on" : "off");
    svg.append(r);
  });
  return svg;
}

function Overview() {
  const v = { visible: false, stale: true };
  const tile = (cls, i, ...kids) => { const core = h("div", "core", ...kids), el = h("section", "shell " + cls, core); el.style.setProperty("--i", String(i)); return { el, core }; };
  const secHead = (text, n, action) => h("div", "sec-h", h("h2", { text }), n != null ? h("span", "sec-n", String(n)) : null, h("span", "grow"), action || null);
  const link = (id, text) => h("a", { class: "sec-a", href: hashFor(id), onclick: tabLink(id) }, text, icon("chev"));
  const eyebrow = h("span", "eyebrow"), title = h("h1", "ov-title"), sub = h("p", "ov-sub");
  const cta = h("button", { class: "cta", type: "button", onclick: () => compose() }, h("span", null, "New message"), h("span", "cta-i", icon("send")));
  const head = h("header", "ov-head", h("div", "grow", eyebrow, title, sub), cta);
  const net = Net((a) => openTab("agent/" + a.key));
  const netSub = h("span", "muted"), netFoot = h("ul", "pairs");
  const tNeeds = tile("t-needs", 0), tNet = tile("t-net", 1, h("div", "sec-h", h("h2", null, "Network"), netSub, h("span", "grow"), link("graph", "Open graph")), net.el, netFoot);
  const tAg = tile("t-stat", 2), tMsg = tile("t-stat", 3), tSys = tile("t-stat t-sys", 4), tAgents = tile("t-agents", 5), tConv = tile("t-convs", 6);
  const bento = h("div", "bento", tNeeds.el, tNet.el, tAg.el, tMsg.el, tSys.el, tAgents.el, tConv.el);
  v.el = h("div", "view ovv", h("div", "page ov", head, bento));
  const ro = new ResizeObserver(() => net.resize());

  const waitingThreads = () => S.threads.filter((t) => threadState(t.thread, t).st === "waiting_on_you");
  function paintHead() {
    const ov = S.ov || {}, team = ov.team, live = S.agents.filter(liveAgent), n = S.held.length + waitingThreads().length;
    eyebrow.replaceChildren(h("i", { class: "st " + (S.conn === "live" ? "live" : S.conn), "aria-hidden": "true" }), S.conn === "live" ? "Live" : "Reconnecting", team ? " · " + team.name : "", " · @" + S.you.handle);
    title.textContent = ov.paused ? "Delivery is paused" : n ? (n === 1 ? "1 thing needs you" : n + " things need you") : "All clear";
    const busy = live.filter((a) => a.state === "busy").length;
    sub.textContent = plural(live.length, "agent") + " online, " + busy + " working right now. " + (n ? "Approve, deny or answer below." : "Nothing is waiting on you.");
  }
  function paintNeeds() {
    const held = S.held, waiting = waitingThreads();
    tNeeds.el.hidden = !held.length && !waiting.length;
    if (tNeeds.el.hidden) return;
    const rows = [];
    for (const i of held) rows.push(h("li", "need",
      h("span", "need-k bad", "Held"),
      h("div", "need-b", h("div", "need-t", h("b", { text: nameOf(i.message.from) }), " wants to send " + (KNOUN[i.message.kind] || "a message") + " to ", h("b", { text: nameOf(i.delivery.to) }), h("span", "need-w", ago(i.message.createdAt))),
        h("p", "need-p", i.text || i.message.preview)),
      h("div", "need-a", h("button", { class: "btn sm", type: "button", onclick: () => decide(i, "deny") }, "Deny…"), h("button", { class: "btn sm primary", type: "button", onclick: () => decide(i, "approve") }, "Approve…"))));
    for (const t of waiting) rows.push(h("li", "need",
      h("span", "need-k warn", "Question"),
      h("div", "need-b", h("div", "need-t", h("b", { text: nameOf(t.lastFrom) }), " is waiting for your answer", h("span", "need-w", ago(t.lastAt))), h("p", "need-p", t.subject || t.lastPreview)),
      h("div", "need-a", h("a", { class: "btn sm primary", href: hashFor("thread/" + t.thread), onclick: tabLink("thread/" + t.thread) }, icon("reply"), "Reply"))));
    tNeeds.core.replaceChildren(secHead("Needs you", rows.length), h("ul", "needs", rows));
  }
  function paintNet() {
    net.build();
    netSub.textContent = plural(net.edges.length, "link") + " " + net.span;
    const lab = (k) => { const x = net.nodes.find((y) => y.key === k); return x ? x.label : k; };
    netFoot.replaceChildren(...net.edges.slice(0, 3).map((e) => h("li", null, h("span", "trunc", lab(e.a)), h("span", { class: "pair-x", "aria-hidden": "true", text: "⇄" }), h("span", "trunc", lab(e.b)), h("span", "grow"), h("span", "pair-n", plural(e.w, "msg")))));
    if (!net.edges.length) netFoot.append(h("li", "muted", "No messages yet. Links appear as agents talk."));
  }
  function stat(label, value, note, extra) { return [h("div", "stat-l", label), h("div", "stat-v", value), extra || null, h("div", "stat-s", note)]; }
  function paintStats() {
    const ov = S.ov || {}, team = ov.team, live = S.agents.filter(liveAgent), busy = live.filter((a) => a.state === "busy").length;
    const bar = h("div", { class: "split", role: "img", "aria-label": busy + " working, " + (live.length - busy) + " idle" }, h("i", "busy"), h("i", "idle"));
    bar.firstChild.style.flexGrow = String(busy); bar.lastChild.style.flexGrow = String(live.length - busy || (live.length ? 0 : 1));
    tAg.core.replaceChildren(...stat("Agents online", NF.format(live.length), busy + " working · " + (live.length - busy) + " idle · " + S.agents.length + " known", bar));
    const now = Date.now(), bins = new Array(12).fill(0);
    let hour = 0;
    for (const e of S.order) { const age = now - ts(e.m.createdAt); if (age < 3600000) { hour++; bins[11 - Math.floor(age / 300000)]++; } }
    const rt = replyTime();
    tMsg.core.replaceChildren(...stat("Messages, last hour", NF.format(hour), rt != null ? "Replies take about " + dur(rt) : "No replies yet", spark(bins)));
    const row = (k, val) => [h("dt", { text: k }), h("dd", null, val)];
    tSys.core.replaceChildren(h("div", "stat-l", "This machine"), h("dl", "sys",
      row("Host", S.you.host || ov.host || ""),
      row("Delivery", ov.paused ? h("span", "pill you", "Paused") : h("span", "pill done", "Live")),
      row("Team", team ? (team.connected ? team.name + ", " + team.membersOnline + " of " + team.members + " online" : team.name + ", relay offline") : "None"),
      row("Unread", NF.format(ov.unread || 0)),
      row("Version", h("span", "m", ov.version || ""))));
  }
  function card(a) {
    const last = lastOf(a), place = a.dir || a.project;
    return h("li", null, h("a", { class: "agc" + (a.state === "busy" ? " busy" : ""), href: hashFor("agent/" + a.key), "data-nav": "", "data-key": "o" + a.key, onclick: tabLink("agent/" + a.key) },
      h("div", "agc-h", glyph(a), h("span", "agc-n trunc", a.local ? a.name : a.name.split("/").pop()),
        h("span", { class: "agc-s " + scls(a.state), title: a.stateAt ? a.state + " since " + stamp(a.stateAt) : null }, stateDot(a.state), a.muted ? "Muted" : STATE_WORD[a.state] || a.state)),
      h("div", "agc-m trunc", [a.harness || a.tool, a.modelShort, place ? place + (a.branch ? " @ " + a.branch : "") : "", a.local ? "" : "@" + a.member].filter(Boolean).join(" · ")),
      h("p", "agc-t" + (a.title ? "" : " none"), a.title || "No session title"),
      h("div", "agc-f", last ? [h("span", "trunc grow", h("span", "muted", (last.out ? "Sent " : "Got ") + (KNOUN[last.e.m.kind] || "a message") + (last.out ? " to " : " from ")), h("b", { text: last.peer })), h("span", "agc-w", ago(last.e.m.createdAt))]
        : h("span", "muted", "No messages yet"))));
  }
  function paintAgents() {
    const live = S.agents.filter(liveAgent);
    const order = (x, y) => (x.local !== y.local ? (x.local ? -1 : 1) : (x.state === "busy") === (y.state === "busy") ? byName(x, y) : x.state === "busy" ? -1 : 1);
    tAgents.core.replaceChildren(secHead("Agents", live.length, link("agents", "All agents")),
      live.length ? h("ul", "agcs", live.sort(order).map(card)) : empty("No agents running", "Start a Claude Code, Codex or OpenCode session and it shows up here."));
  }
  function paintConvs() {
    const list = S.threads.slice(0, 7);
    tConv.core.replaceChildren(secHead("Conversations", null, link("threads", "All")),
      list.length ? h("ul", "cvs", list.map((t) => {
        const cs = threadState(t.thread, t), id = "thread/" + t.thread;
        return h("li", null, h("a", { class: "cv" + (t.unread ? " unread" : ""), href: hashFor(id), "data-nav": "", "data-key": "v" + t.thread, onclick: tabLink(id) },
          h("span", "cv-t trunc", t.subject || "(no text)"),
          h("span", "cv-m", h("span", "trunc", t.participants.slice(0, 2).map(nameOf).join(", ") + (t.participants.length > 2 ? " +" + (t.participants.length - 2) : "")), h("span", "grow"), statePill(cs), h("span", "cv-a", ago(t.lastAt)))));
      })) : empty("No conversations yet", "When an agent, or you, sends a message, it shows up here."));
  }
  function paint() { if (!v.visible) { v.stale = true; return; } v.stale = false; paintHead(); paintNeeds(); paintStats(); paintNet(); paintAgents(); paintConvs(); }
  const soon = debounce(paint, 250);
  v.show = () => { v.visible = true; ro.observe(net.el); if (v.stale) paint(); requestAnimationFrame(() => v.el.classList.add("in")); };
  v.hide = () => { v.visible = false; ro.disconnect(); };
  v.destroy = () => v.hide();
  v.onMessage = () => soon();
  v.onDelivery = () => soon();
  v.onAgents = () => soon();
  v.onHeld = () => soon();
  v.onCounts = () => soon();
  v.onThreads = () => soon();
  v.onTheme = () => net.draw();
  v.rebuild = () => soon();
  return v;
}
`;
