// Stylesheet for the web UI (served as /app.css; no inline styles under the CSP).

// Neutral zinc surfaces and one blue accent; status colours are kept for status. Every text
// colour (faint included) keeps 4.5:1 on every surface it sits on.
const LIGHT = `--bg:#FFFFFF;--panel:#FAFAFA;--raised:#F1F1F3;--card:#FFFFFF;--sunk:#F7F7F8;--hair:#E7E7EA;--hair-strong:#D4D4D8;--text:#18181B;--muted:#52525B;--faint:#66666F;
--accent:#2563EB;--accent-fill:#2563EB;--on-accent:#FFFFFF;--info:#2563EB;--ok:#15803D;--warn:#A15C07;--danger:#DC2626;
--k-info:#71717A;--k-ask:#2563EB;--k-request:#2563EB;--k-handoff:#2563EB;--k-review_request:#2563EB;--k-review_result:#15803D;--k-reply:#15803D;--k-ack:#15803D;
--h-claude:#A1A1AA;--h-codex:#A1A1AA;--h-opencode:#A1A1AA;--h-gemini:#A1A1AA;--h-copilot:#A1A1AA;--h-cursor:#A1A1AA;--h-kiro:#A1A1AA;--h-devin:#A1A1AA;--h-agy:#A1A1AA;--h-worker:#A1A1AA;--h-generic:#A1A1AA;
--well:#F6F6F7;--shell-bg:rgb(24 24 27 / .025);--shell-ring:rgb(24 24 27 / .055);--core-hi:0 1px 2px rgb(24 24 27 / .04),0 10px 28px -14px rgb(24 24 27 / .12),inset 0 0 0 1px rgb(24 24 27 / .05);--glow:rgb(37 99 235 / .07);--glow-2:rgb(37 99 235 / .03);--glow-strong:rgb(24 24 27 / .35);
--shadow:0 12px 32px -12px rgb(24 24 27 / .18),0 1px 3px rgb(24 24 27 / .06);--scrim:rgb(24 24 27 / .32);color-scheme:light`;

const SOURCE = `
:root{
--font-mono:"Geist Mono","JetBrains Mono",ui-monospace,"SF Mono","Cascadia Code",Menlo,Consolas,"Liberation Mono",monospace;
--font-ui:"Geist","Satoshi","SF Pro Text",ui-sans-serif,system-ui,-apple-system,"Segoe UI",Roboto,"Noto Sans",Ubuntu,Cantarell,sans-serif;
--r-chip:4px;--r-ctl:6px;--r-panel:10px;
--ease-out:cubic-bezier(.16,1,.3,1);--spring:cubic-bezier(.32,.72,0,1);--ease-in:cubic-bezier(.7,0,.84,0);--d1:120ms;--d2:180ms;--d3:280ms;
--z-drawer:20;--z-overlay:30;--z-toast:40;
--ribbon:48px;--explorer-w:260px;--inspector-w:300px;--tabbar:40px;--status:28px;
--bg:#070708;--panel:#0C0C0E;--raised:#1A1A1E;--card:#0F0F12;--sunk:#09090A;--hair:#202024;--hair-strong:#2E2E34;--text:#EDEDEF;--muted:#A1A1AA;--faint:#8B8B94;
--accent:#6EA0FF;--accent-fill:#2F6FEB;--on-accent:#FFFFFF;--info:#6EA0FF;--ok:#4CC38A;--warn:#E5A445;--danger:#F2555A;
--k-info:#71717A;--k-ask:#6EA0FF;--k-request:#6EA0FF;--k-handoff:#6EA0FF;--k-review_request:#6EA0FF;--k-review_result:#4CC38A;--k-reply:#4CC38A;--k-ack:#4CC38A;
--h-claude:#71717A;--h-codex:#71717A;--h-opencode:#71717A;--h-gemini:#71717A;--h-copilot:#71717A;--h-cursor:#71717A;--h-kiro:#71717A;--h-devin:#71717A;--h-agy:#71717A;--h-worker:#71717A;--h-generic:#71717A;
--well:#151519;--shell-bg:rgb(255 255 255 / .025);--shell-ring:rgb(255 255 255 / .06);--core-hi:inset 0 1px 0 rgb(255 255 255 / .05),inset 0 0 0 1px rgb(255 255 255 / .045);--glow:rgb(80 120 255 / .10);--glow-2:rgb(120 90 255 / .05);--glow-strong:rgb(110 160 255 / .45);
--shadow:0 16px 40px -16px rgb(0 0 0 / .7),0 1px 3px rgb(0 0 0 / .4);--scrim:rgb(0 0 0 / .55);color-scheme:dark}
:root[data-theme=light]{${LIGHT}}
@media (prefers-color-scheme:light){:root[data-theme=system]{${LIGHT}}}
*,*::before,*::after{box-sizing:border-box}
[hidden]{display:none!important}
html,body{height:100%;margin:0}
html{-webkit-text-size-adjust:100%;-webkit-tap-highlight-color:transparent}
@media (pointer:fine){html{overscroll-behavior:none}}
body{background:var(--bg);color:var(--text);font:13px/1.5 var(--font-ui);-webkit-font-smoothing:antialiased;-moz-osx-font-smoothing:grayscale;font-feature-settings:"cv11","ss01";overflow:hidden;touch-action:manipulation}
button,input,select,textarea{font:inherit;color:inherit}
*{scrollbar-width:thin;scrollbar-color:var(--hair-strong) transparent}
a{color:var(--accent);text-decoration:none}
a:hover{text-decoration:underline;text-underline-offset:3px}
:focus-visible{outline:2px solid var(--accent);outline-offset:2px}
::selection{background:color-mix(in srgb,var(--accent) 30%,transparent)}
.mono,code,kbd,.m{font-family:var(--font-mono);font-size:.94em}
.ago,.stat-n,.sb,.c,.n,time{font-variant-numeric:tabular-nums}
.muted{color:var(--muted)}.small{font-size:12px}
.sr-only{position:absolute;width:1px;height:1px;overflow:hidden;clip-path:inset(50%);white-space:nowrap}
.trunc{overflow:hidden;text-overflow:ellipsis;white-space:nowrap;min-width:0}
.grow{flex:1;min-width:0}
.skip{position:fixed;left:8px;top:-60px;z-index:var(--z-toast);background:var(--accent-fill);color:var(--on-accent);padding:8px 12px;border-radius:var(--r-ctl);font-weight:600}
.skip:focus{top:8px}
svg.i{width:16px;height:16px;flex:none;fill:none;stroke:currentColor;stroke-width:1.6;stroke-linecap:round;stroke-linejoin:round}
.small svg.i,.btn.sm svg.i{width:14px;height:14px}

/* ---------------------------------------------------------------- shell */
.app{display:grid;height:100vh;height:100dvh;grid-template-columns:var(--ribbon) var(--explorer-w) minmax(0,1fr) var(--inspector-w);grid-template-rows:minmax(0,1fr) var(--status);grid-template-areas:"ribbon explorer ws inspector" "status status status status"}
.app.no-explorer{--explorer-w:0px}.app.no-explorer .explorer{display:none}
.app.no-inspector{--inspector-w:0px}.app.no-inspector .inspector{display:none}
.ribbon{grid-area:ribbon;display:flex;flex-direction:column;align-items:center;gap:2px;padding:10px 0;background:var(--sunk);border-right:1px solid var(--hair);z-index:2}
.brand{display:grid;place-items:center;width:32px;height:32px;margin-bottom:10px;border-radius:var(--r-ctl);color:var(--text)}
.brand svg{width:22px;height:22px}
.brand:hover{text-decoration:none;background:var(--raised)}
.rb{position:relative;display:grid;place-items:center;width:34px;height:34px;border:0;border-radius:var(--r-ctl);background:none;color:var(--faint);cursor:pointer;transition:color var(--d1) var(--ease-out),background-color var(--d1) var(--ease-out)}
.rb svg.i{width:18px;height:18px}
.rb:hover{color:var(--text);background:var(--raised);text-decoration:none}
.rb:active{transform:translateY(1px)}
.rb[aria-current=page]{color:var(--text);background:var(--raised)}
.rb-l{position:absolute;left:calc(100% + 10px);top:50%;transform:translate(-4px,-50%);padding:4px 8px;border-radius:var(--r-ctl);background:var(--text);color:var(--bg);font:500 12px/1.4 var(--font-ui);white-space:nowrap;pointer-events:none;opacity:0;transition:opacity var(--d1) var(--ease-out),transform var(--d1) var(--ease-out);z-index:var(--z-overlay)}
.rb:hover .rb-l,.rb:focus-visible .rb-l{opacity:1;transform:translate(0,-50%)}
.rb-gap{flex:1}
.badge-n{position:absolute;top:0;right:-2px;min-width:16px;height:16px;padding:0 4px;border-radius:8px;background:var(--accent-fill);color:var(--on-accent);font:600 10px/16px var(--font-ui);text-align:center;font-variant-numeric:tabular-nums}
.badge-n.hot{background:var(--danger);color:#fff}

.explorer,.inspector{display:flex;flex-direction:column;min-height:0;background:var(--panel)}
.explorer{grid-area:explorer;border-right:1px solid var(--hair)}
.inspector{grid-area:inspector;border-left:1px solid var(--hair)}
.side-h{display:flex;align-items:center;gap:6px;height:var(--tabbar);padding:0 8px 0 16px;border-bottom:1px solid var(--hair);flex:none}
.side-h h2{margin:0;font:600 13px/1 var(--font-ui);color:var(--text)}
.side-b{flex:1;overflow:auto;overscroll-behavior:contain;padding:10px 0 16px}
.filter{margin:0 10px 8px;display:block}
.filter input{width:100%;height:30px;padding:0 10px;border:1px solid var(--hair);border-radius:var(--r-ctl);background:var(--bg);font-size:12.5px}
.filter input::placeholder{color:var(--faint)}
.grp{margin:14px 0 4px;padding:0 16px;display:flex;align-items:center;gap:6px;font:500 12px/24px var(--font-ui);color:var(--faint)}
.grp .seg{margin-left:auto}
.tree{list-style:none;margin:0;padding:0 6px}
.tree .tree{padding:0}
.tree details>summary{list-style:none;display:flex;align-items:center;gap:6px;min-height:30px;padding:0 8px;border-radius:var(--r-ctl);cursor:pointer;font:500 12.5px/1.3 var(--font-ui);color:var(--text)}
.tree details>summary::-webkit-details-marker{display:none}
.tree summary .chev{width:12px;height:12px;transition:transform var(--d1) var(--ease-out);color:var(--faint)}
.tree details[open]>summary .chev{transform:rotate(90deg)}
.tree summary:hover,.ti:hover{background:var(--raised)}
.ti{display:flex;align-items:center;gap:8px;width:100%;min-height:30px;padding:4px 8px 4px 28px;border:0;border-radius:var(--r-ctl);background:none;text-align:left;cursor:pointer;color:var(--text);font-size:12.5px}
.ti:hover{text-decoration:none}
.ti.on{background:var(--raised);color:var(--text)}
.ti .sub{color:var(--faint);font-size:12px}
.ti .n{margin-left:auto;min-width:18px;height:18px;padding:0 5px;border-radius:9px;background:var(--accent-fill);color:var(--on-accent);font:600 10.5px/18px var(--font-ui);text-align:center}
.ti.conv{padding:6px 8px 6px 10px;align-items:flex-start;flex-direction:column;gap:2px}
.ti.conv .ln{display:flex;align-items:center;gap:6px;width:100%;min-width:0}
.ti.conv .t{font-weight:500}
.ti.conv.unread .t{font-weight:600}
.side-empty{margin:0;padding:6px 16px;color:var(--faint);font-size:12px}
.cgrp{display:grid;grid-template-columns:minmax(0,1fr) auto;align-items:start}
.xn{margin:6px 4px 0 0;height:22px;padding:0 6px;border:1px solid var(--hair-strong);border-radius:var(--r-chip);background:none;color:var(--muted);font:500 11px/1 var(--font-ui);cursor:pointer}
.xn:hover,.xn[aria-expanded=true]{color:var(--text);background:var(--raised)}
.csub{grid-column:1/-1}
.csub .ti.conv{padding-left:24px}
.smk{flex:none;width:12px;font-size:9px;text-align:center}
.smk.held{color:var(--danger)}.smk.you{color:var(--warn)}.smk.await{color:var(--accent)}

/* state dots: shape and colour, never colour alone */
.st{display:inline-block;width:8px;height:8px;flex:none;border-radius:50%;border:1.5px solid var(--faint)}
.st.busy{position:relative;background:var(--accent);border-color:var(--accent)}
.st.busy::after{content:"";position:absolute;inset:-4px;border:1.5px solid var(--accent);border-radius:50%;opacity:.5;animation:busy 1.8s ease-in-out infinite}
.st.idle,.st.live{background:var(--ok);border-color:var(--ok)}
.st.offline,.st.stale{background:transparent;border-style:dashed}
.st.connecting{background:var(--warn);border-color:var(--warn)}
.st.down{background:var(--danger);border-color:var(--danger)}
.hg{display:inline-grid;place-items:center;width:18px;height:18px;flex:none;border-radius:5px;border:1px solid var(--hair-strong);background:var(--raised);font:600 10px/1 var(--font-ui);color:var(--muted)}

.workspace{grid-area:ws;display:flex;flex-direction:column;min-width:0;min-height:0;background:var(--bg)}
.workspace:focus{outline:none}
.tabbar{display:flex;align-items:stretch;height:var(--tabbar);flex:none;background:var(--panel);border-bottom:1px solid var(--hair)}
.tabbar>.tb{flex:none;align-self:center;margin:0 4px}
.tabs{display:flex;align-items:stretch;min-width:0;flex:1;overflow-x:auto;scrollbar-width:none}
.tabs::-webkit-scrollbar{display:none}
.tabs.fl{mask-image:linear-gradient(90deg,transparent,#000 32px)}
.tabs.fr{mask-image:linear-gradient(90deg,#000 calc(100% - 32px),transparent)}
.tabs.fl.fr{mask-image:linear-gradient(90deg,transparent,#000 32px,#000 calc(100% - 32px),transparent)}
.tabmenu li{display:flex;align-items:center;gap:4px}
.tabmenu button:first-child{flex:1;width:auto;margin:0;min-width:0}
.tabmenu button:first-child>span:not(.c){flex:0 1 auto;max-width:60%}
.tabmenu button .c{flex:1 1 0;margin-left:6px;font:12.5px var(--font-ui)}
.tabmenu button[aria-current]{background:var(--raised)}
.tabmenu .x{flex:none;width:30px;margin:0;justify-content:center}
.tab{position:relative;display:flex;align-items:center;flex:0 1 200px;min-width:132px;max-width:220px;border-right:1px solid var(--hair);color:var(--muted)}
.tab>.tab-b{display:flex;align-items:center;gap:8px;min-width:0;flex:1;height:100%;padding:0 4px 0 14px;border:0;background:none;cursor:pointer;font:500 12.5px/1 var(--font-ui);color:inherit;text-align:left}
.tab>.tab-b:focus-visible{outline-offset:-3px}
.tab .x{display:grid;place-items:center;width:22px;height:22px;margin-right:6px;border:0;border-radius:var(--r-chip);background:none;color:var(--muted);cursor:pointer;opacity:0;transition:opacity var(--d1) var(--ease-out)}
.tab .x svg.i{width:13px;height:13px}
.tab:hover .x,.tab .x:focus-visible,.tab.sel .x{opacity:1}
.tab .x:hover{background:var(--raised);color:var(--text)}
.tab:hover{color:var(--text)}
.tab.sel{background:var(--bg);color:var(--text)}
.tab.sel::after{content:"";position:absolute;left:0;right:0;bottom:-1px;height:1px;background:var(--bg)}
.tab.sel::before{content:"";position:absolute;left:0;right:0;top:0;height:2px;background:var(--accent)}
.tab.other{color:var(--text)}
.tab.other::before{content:"";position:absolute;left:0;right:0;top:0;height:2px;background:var(--hair-strong)}
.tab .hg{width:16px;height:16px;font-size:9px}
.tb{display:grid;place-items:center;width:30px;height:30px;border:0;border-radius:var(--r-ctl);background:none;color:var(--faint);cursor:pointer}
.tb:hover{background:var(--raised);color:var(--text)}
.tb[aria-pressed=true]{color:var(--text)}
.tb.mob{display:none}
.panes{position:relative;flex:1;min-height:0;display:grid;grid-template-columns:minmax(0,1fr)}
.panes.split{grid-template-columns:minmax(0,1fr) minmax(0,1fr)}
.pane{position:relative;min-width:0;min-height:0;container-type:inline-size;container-name:pane}
.panes.split .pane+.pane{border-left:1px solid var(--hair)}
.panes.split .pane.focus{box-shadow:inset 0 2px 0 var(--accent)}
.view{position:absolute;inset:0;overflow:auto;overscroll-behavior:contain}
.page{max-width:1080px;margin:0 auto;padding:28px 32px 56px}
.page.narrow{max-width:820px}
.page.wide{max-width:1240px}

.statusbar{grid-area:status;display:flex;align-items:center;gap:2px;padding:0 8px;background:var(--sunk);border-top:1px solid var(--hair);font:12px/1 var(--font-ui);color:var(--faint);white-space:nowrap;overflow:hidden}
.sb{display:inline-flex;align-items:center;gap:6px;height:22px;padding:0 8px;border:0;border-radius:var(--r-chip);background:none;color:inherit;font:inherit}
.sb svg.i{width:14px;height:14px}
button.sb{cursor:pointer}
button.sb:hover{background:var(--raised);color:var(--text)}
.sb b{color:var(--text);font-weight:600}
.sb.hot b,.sb.hot{color:var(--danger)}
.sb.warn,.sb.warn b{color:var(--warn)}
.sb .st{width:7px;height:7px}
.sb-gap{flex:1}

.banner{display:flex;align-items:center;gap:12px;padding:9px 16px;background:color-mix(in srgb,var(--danger) 10%,var(--panel));border-bottom:1px solid color-mix(in srgb,var(--danger) 30%,transparent);font:13px var(--font-ui);color:var(--text)}
.banner.calm{background:color-mix(in srgb,var(--warn) 10%,var(--panel));border-color:color-mix(in srgb,var(--warn) 30%,transparent)}
.scrim{position:fixed;inset:0;background:var(--scrim);z-index:calc(var(--z-drawer) - 1)}

/* ---------------------------------------------------------------- controls */
.btn{display:inline-flex;align-items:center;justify-content:center;gap:6px;height:32px;padding:0 12px;border:1px solid var(--hair-strong);border-radius:var(--r-ctl);background:var(--card);color:var(--text);font:500 13px/1 var(--font-ui);cursor:pointer;white-space:nowrap;transition:background-color var(--d1) var(--ease-out),border-color var(--d1) var(--ease-out),transform var(--d1) var(--ease-out)}
.btn:hover{background:var(--raised);text-decoration:none}
.btn:active{transform:translateY(1px)}
.btn:disabled{opacity:.45;cursor:not-allowed;transform:none}
.btn.primary{background:var(--accent-fill);border-color:var(--accent-fill);color:var(--on-accent)}
.btn.primary:hover{background:color-mix(in srgb,var(--accent-fill) 88%,#000)}
.btn.danger{color:var(--danger);border-color:color-mix(in srgb,var(--danger) 45%,transparent);background:transparent}
.btn.danger:hover{background:color-mix(in srgb,var(--danger) 10%,transparent)}
.btn.ghost{border-color:transparent;background:transparent;color:var(--muted)}
.btn.ghost:hover{color:var(--text);background:var(--raised)}
.btn.sm{height:28px;padding:0 10px;font-size:12.5px}
.btn.icon{width:32px;padding:0}
.btn.sm.icon{width:28px}
input[type=text],input[type=search],input:not([type]),select,textarea{border:1px solid var(--hair-strong);border-radius:var(--r-ctl);background:var(--bg);color:var(--text)}
input[type=text],input[type=search],input:not([type]),select{height:32px;padding:0 10px}
select{padding-right:6px;background-color:var(--bg);color:var(--text)}
textarea{width:100%;min-height:96px;padding:10px 12px;resize:vertical;line-height:1.5}
input::placeholder,textarea::placeholder{color:var(--faint)}
input:focus-visible,select:focus-visible,textarea:focus-visible{outline:2px solid color-mix(in srgb,var(--accent) 55%,transparent);outline-offset:0;border-color:var(--accent)}
input[type=checkbox]{width:16px;height:16px;margin:0;accent-color:var(--accent-fill)}
.check{display:inline-flex;align-items:center;gap:8px;min-height:28px;cursor:pointer;font-size:13px;color:var(--muted)}
.check:hover{color:var(--text)}
.field{display:flex;flex-direction:column;gap:6px;min-width:0}
.field>span{font:500 12.5px/1 var(--font-ui);color:var(--muted)}
.seg{display:inline-flex;padding:2px;gap:2px;border:1px solid var(--hair);border-radius:var(--r-ctl);background:var(--sunk);flex:none}
.seg button{height:24px;padding:0 10px;border:0;border-radius:var(--r-chip);background:transparent;color:var(--muted);cursor:pointer;font:500 12px/1 var(--font-ui);white-space:nowrap}
.seg button:hover{color:var(--text)}
.seg button[aria-pressed=true]{background:var(--raised);color:var(--text);box-shadow:0 1px 2px rgb(0 0 0 / .15)}
kbd{display:inline-block;min-width:20px;padding:2px 6px;border:1px solid var(--hair-strong);border-radius:var(--r-chip);background:var(--raised);font-size:11px;text-align:center;color:var(--text)}
.kcode{display:inline-flex;align-items:center;height:20px;padding:0 7px;border:1px solid var(--hair-strong);border-radius:var(--r-chip);font:500 11.5px/1 var(--font-ui);color:var(--muted);white-space:nowrap;flex:none}
.chip{display:inline-flex;align-items:center;gap:5px;max-width:100%;height:22px;padding:0 8px;border:1px solid var(--hair);border-radius:var(--r-chip);background:var(--raised);font:12px/1 var(--font-ui);color:var(--muted);white-space:nowrap}
a.chip{color:var(--text)}
a.chip:hover{text-decoration:none;border-color:var(--hair-strong)}
.chip>span{overflow:hidden;text-overflow:ellipsis}
.chip.s-delivered>span:first-child,.chip.s-seen>span:first-child,.chip.s-acked>span:first-child,.chip.s-replied>span:first-child{color:var(--ok)}
.chip.s-queued>span:first-child,.chip.s-sent>span:first-child{color:var(--accent)}
.chip.s-held,.chip.s-refused,.chip.s-failed,.chip.s-expired{color:var(--danger);border-color:color-mix(in srgb,var(--danger) 35%,transparent)}
.chips{display:flex;flex-wrap:wrap;gap:6px;align-items:center;min-width:0}
.k-info{--k:var(--k-info)}.k-ask{--k:var(--k-ask)}.k-request{--k:var(--k-request)}.k-handoff{--k:var(--k-handoff)}.k-review_request{--k:var(--k-review_request)}.k-review_result{--k:var(--k-review_result)}.k-reply{--k:var(--k-reply)}.k-ack{--k:var(--k-ack)}

.vh{display:flex;align-items:center;gap:12px;flex-wrap:wrap;margin-bottom:20px}
.vh h1,.vt{margin:0;font:600 20px/1.2 var(--font-ui);letter-spacing:-.015em;text-wrap:balance}
.vh .sub,.view-head .sum{color:var(--muted);font-size:13px}
.vh .acts{margin-left:auto;display:flex;gap:8px;align-items:center;flex-wrap:wrap}
h2.sec{margin:32px 0 12px;font:600 14px/1.2 var(--font-ui);color:var(--text);display:flex;align-items:center;gap:8px}
h2.sec .muted{font-weight:500}
.empty{display:grid;justify-items:start;gap:6px;padding:24px;border:1px dashed var(--hair-strong);border-radius:var(--r-panel);color:var(--muted);max-width:60ch}
.empty strong{color:var(--text);font:600 14px var(--font-ui)}
.empty code{padding:1px 5px;border-radius:var(--r-chip);background:var(--raised);color:var(--text)}
.skel{display:grid;gap:8px}
.skel i{display:block;height:48px;border-radius:var(--r-ctl);background:linear-gradient(90deg,var(--panel),var(--raised),var(--panel));background-size:200% 100%;animation:shimmer 1.4s linear infinite}
.panel{display:flex;flex-direction:column;min-width:0;border:1px solid var(--hair);border-radius:var(--r-panel);background:var(--card);overflow:hidden}
.panel-h{display:flex;align-items:center;gap:8px;min-height:48px;padding:0 12px 0 16px;border-bottom:1px solid var(--hair);flex:none}
.panel-h h2{margin:0;font:600 14px/1.2 var(--font-ui)}

/* ---------------------------------------------------------------- overview */
.ovv{background:radial-gradient(900px 420px at 18% -8%,var(--glow),transparent 70%),radial-gradient(700px 360px at 92% 4%,var(--glow-2),transparent 70%)}
.page.ov{max-width:1280px;padding:44px 40px 96px}
.ov-head{display:flex;align-items:flex-end;gap:24px;margin-bottom:28px}
.eyebrow{display:inline-flex;align-items:center;gap:7px;padding:5px 11px 5px 9px;border-radius:999px;background:var(--shell-bg);box-shadow:inset 0 0 0 1px var(--shell-ring);font:500 11px/1 var(--font-ui);letter-spacing:.06em;text-transform:uppercase;color:var(--muted)}
.eyebrow .st{width:6px;height:6px}
.ov-title{margin:16px 0 0;font:600 clamp(28px,3.2vw,40px)/1.08 var(--font-ui);letter-spacing:-.035em;text-wrap:balance}
.ov-sub{margin:12px 0 0;max-width:62ch;color:var(--muted);font-size:15px;line-height:1.55;text-wrap:pretty}
.cta{display:inline-flex;align-items:center;gap:12px;height:44px;padding:0 6px 0 20px;border:0;border-radius:999px;background:var(--text);color:var(--bg);font:500 14px/1 var(--font-ui);cursor:pointer;flex:none;transition:transform var(--d2) var(--spring),box-shadow var(--d2) var(--spring)}
.cta-i{display:grid;place-items:center;width:32px;height:32px;border-radius:50%;background:color-mix(in srgb,var(--bg) 14%,transparent);transition:transform var(--d2) var(--spring)}
.cta-i svg.i{width:15px;height:15px}
.cta:hover{box-shadow:0 10px 30px -10px var(--glow-strong)}
.cta:hover .cta-i{transform:translate(2px,-1px) scale(1.06)}
.cta:active{transform:scale(.98)}
.bento{display:grid;grid-template-columns:repeat(12,minmax(0,1fr));gap:16px;align-items:stretch}
.shell{--i:0;padding:5px;border-radius:22px;background:var(--shell-bg);box-shadow:inset 0 0 0 1px var(--shell-ring);min-width:0}
.core{height:100%;padding:20px 22px;border-radius:17px;background:var(--card);box-shadow:var(--core-hi);min-width:0}
.ovv.in .shell{animation:rise .8s var(--spring) both;animation-delay:calc(var(--i) * 70ms)}
.t-needs{grid-column:1/-1}
.t-net{grid-column:1/span 8;grid-row:span 3}
.t-net .core{display:flex;flex-direction:column}
.t-stat{grid-column:9/span 4}
.t-agents{grid-column:1/span 8}
.t-convs{grid-column:9/span 4}
.sec-h{display:flex;align-items:baseline;gap:10px;margin-bottom:16px;min-width:0}
.sec-h h2{margin:0;font:600 15px/1.3 var(--font-ui);letter-spacing:-.01em}
.sec-h .muted{font-size:13px;color:var(--faint)}
.sec-n{color:var(--faint);font-size:13px;font-variant-numeric:tabular-nums}
.sec-a{display:inline-flex;align-items:center;gap:2px;color:var(--muted);font-size:13px;white-space:nowrap;transition:color var(--d1) var(--ease-out)}
.sec-a:hover{color:var(--text);text-decoration:none}
.sec-a svg.i{width:14px;height:14px}
.needs,.agcs,.cvs,.pairs{list-style:none;margin:0;padding:0}
.needs{display:grid;gap:8px}
.need{display:grid;grid-template-columns:84px minmax(0,1fr) auto;gap:18px;align-items:center;padding:14px 16px;border-radius:14px;background:var(--well)}
.need-k{justify-self:start;padding:5px 10px;border-radius:999px;font:500 12px/1 var(--font-ui);background:color-mix(in srgb,currentColor 14%,transparent)}
.need-k.bad{color:var(--danger)}.need-k.warn{color:var(--warn)}
.need-t{font-size:14px;color:var(--muted)}
.need-t b{color:var(--text);font-weight:600}
.need-w{margin-left:10px;font-size:12px;color:var(--faint)}
.need-p{margin:4px 0 0;font-size:13.5px;line-height:1.45;color:var(--muted);display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;overflow:hidden;overflow-wrap:anywhere}
.need-a{display:flex;gap:8px}
.net-c{position:relative;flex:1;min-height:340px;margin:0 -8px}
.net-c canvas{position:absolute;inset:0;width:100%;height:100%;touch-action:none}
.net-tip{position:absolute;left:0;top:0;z-index:2;display:grid;gap:2px;min-width:160px;padding:9px 11px;border-radius:12px;background:var(--card);box-shadow:inset 0 0 0 1px var(--hair-strong),var(--shadow);font-size:12px;color:var(--muted);pointer-events:none}
.net-tip b{color:var(--text);font-size:13px;font-weight:600}
.pairs{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:8px;margin-top:12px}
.pairs li{display:flex;align-items:center;gap:6px;min-width:0;padding:9px 12px;border-radius:12px;background:var(--well);font-size:12.5px}
.pairs li.muted{grid-column:1/-1}
.pair-x{color:var(--faint);flex:none}
.pair-n{flex:none;color:var(--faint);font-variant-numeric:tabular-nums}
.t-stat .core{display:flex;flex-direction:column;gap:6px}
.stat-l{font:500 12.5px/1.3 var(--font-ui);color:var(--muted)}
.stat-v{font:600 34px/1.05 var(--font-ui);letter-spacing:-.035em;font-variant-numeric:tabular-nums}
.stat-s{margin-top:auto;font-size:12.5px;color:var(--faint)}
.split{display:flex;gap:3px;height:6px;margin:8px 0 6px}
.split i{flex:0 0 auto;min-width:0;border-radius:3px}
.split .busy{background:var(--accent)}.split .idle{background:var(--ok);opacity:.7}
.spark{display:block;width:100%;height:40px;margin:6px 0 4px}
.spark .on{fill:var(--accent);opacity:.85}.spark .off{fill:var(--hair-strong)}
.sys{display:grid;grid-template-columns:max-content minmax(0,1fr);gap:7px 16px;margin:8px 0 0;font-size:12.5px}
.sys dt{color:var(--faint)}
.sys dd{margin:0;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.agcs{display:grid;grid-template-columns:repeat(auto-fill,minmax(260px,1fr));gap:10px}
.agc{display:flex;flex-direction:column;gap:3px;height:100%;padding:14px 16px 12px;border-radius:14px;background:var(--well);color:var(--text);transition:background-color var(--d2) var(--spring),transform var(--d2) var(--spring)}
.agc:hover{text-decoration:none;background:var(--raised);transform:translateY(-1px)}
.agc:focus-visible{outline-offset:2px}
.agc-h{display:flex;align-items:center;gap:9px;min-width:0}
.agc-h .hg{width:22px;height:22px;border-radius:7px;font-size:10.5px;color:var(--text)}
.agc-n{font:600 14.5px/1.3 var(--font-ui)}
.agc-s{margin-left:auto;display:inline-flex;align-items:center;gap:7px;flex:none;font-size:12px;color:var(--faint);white-space:nowrap}
.agc.busy .agc-s{color:var(--accent)}
.agc-m{margin-top:4px;font-size:12px;color:var(--faint)}
.agc-t{flex:1;margin:8px 0 0;font-size:13.5px;line-height:1.45;color:var(--text);display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;overflow:hidden;min-height:2.9em}
.agc-t.none{color:var(--faint)}
.agc-f{display:flex;gap:12px;align-items:center;min-width:0;margin-top:10px;padding-top:10px;border-top:1px solid var(--hair);font-size:12px;color:var(--muted)}
.agc-f b{font-weight:500;color:var(--text)}
.agc-w{flex:none;color:var(--faint);font-variant-numeric:tabular-nums}
.cvs{display:grid;gap:2px;margin:0 -8px}
.cv{display:grid;gap:6px;padding:11px 10px;border-radius:12px;color:var(--text);transition:background-color var(--d2) var(--spring)}
.cv:hover{background:var(--well);text-decoration:none}
.cv:focus-visible{outline-offset:-2px}
.cv-t{font-size:13.5px;font-weight:500}
.cv.unread .cv-t{font-weight:600}
.cv-m{display:flex;align-items:center;gap:8px;min-width:0;font-size:12px;color:var(--faint)}
.cv-a{flex:none;font-variant-numeric:tabular-nums}
@keyframes rise{from{opacity:0;transform:translateY(18px)}to{opacity:1;transform:none}}

/* ---------------------------------------------------------------- graph */
.graph{display:grid;grid-template-rows:auto minmax(0,1fr);overflow:hidden}
.view-head{display:flex;align-items:center;gap:12px;flex-wrap:wrap;padding:20px 24px 14px}
.view-head .acts{margin-left:auto;display:flex;align-items:center;gap:8px;flex-wrap:wrap}
.gwrap{position:relative;margin:0 24px 24px;border:1px solid var(--hair);border-radius:var(--r-panel);background:var(--card);overflow:hidden;min-height:260px}
.gwrap canvas{position:absolute;inset:0;width:100%;height:100%;touch-action:none;cursor:grab}
.gwrap canvas.drag{cursor:grabbing}
.gzoom{position:absolute;right:12px;top:12px;display:flex;flex-direction:column;gap:4px}
.gzoom .btn{background:var(--panel)}
.glist{position:absolute;left:12px;top:12px;width:min(250px,calc(100% - 70px));max-height:calc(100% - 60px);overflow:auto;padding:6px;border:1px solid var(--hair);border-radius:var(--r-ctl);background:color-mix(in srgb,var(--panel) 94%,transparent);box-shadow:var(--shadow)}
.glist summary{margin:2px 6px;min-height:24px;display:flex;align-items:center;cursor:pointer;font:600 12.5px/1 var(--font-ui);color:var(--text)}
.glist[open] summary{margin-bottom:6px}
.glist ol{list-style:none;margin:0;padding:0}
.glist button{display:flex;align-items:center;gap:8px;width:100%;min-height:28px;padding:2px 6px;border:0;border-radius:var(--r-chip);background:none;cursor:pointer;text-align:left;font:12.5px var(--font-ui)}
.glist button:hover,.glist button.hot{background:var(--raised)}
.glist .c{margin-left:auto;color:var(--faint);font-size:12px}
.glegend{position:absolute;left:12px;bottom:10px;display:flex;flex-wrap:wrap;gap:4px 14px;max-width:calc(100% - 24px);font:12px var(--font-ui);color:var(--faint);pointer-events:none}
.glegend span{display:inline-flex;align-items:center;gap:6px}
.glegend i{width:8px;height:8px;border-radius:50%;background:var(--h)}

/* ---------------------------------------------------------------- lists */
.list{display:grid;gap:1px;border:1px solid var(--hair);border-radius:var(--r-panel);background:var(--hair);overflow:hidden}
.row{display:grid;gap:5px;padding:12px 16px;background:var(--card);color:var(--text);min-width:0;transition:background-color var(--d1) var(--ease-out)}
a.row:hover{background:var(--raised);text-decoration:none}
.row:focus-visible{outline-offset:-2px}
.line{display:flex;align-items:center;gap:8px;min-width:0}
.subj{font-weight:600;font-size:13.5px}
.ago{color:var(--faint);font-size:12px;white-space:nowrap}
.who{font-weight:600;color:var(--text)}
.pill{display:inline-flex;align-items:center;height:20px;padding:0 8px;border-radius:10px;font:500 11.5px/1 var(--font-ui);white-space:nowrap;background:color-mix(in srgb,currentColor 13%,transparent)}
.pill.you{color:var(--warn)}.pill.await{color:var(--accent)}.pill.done{color:var(--ok)}.pill.unread{color:var(--accent)}.pill.held{color:var(--danger)}.pill.muted{color:var(--muted)}
mark{background:color-mix(in srgb,var(--warn) 28%,transparent);color:var(--text);border-radius:2px;padding:0 1px}
.filters{display:grid;grid-template-columns:2fr repeat(4,minmax(0,1fr));gap:12px;margin-bottom:18px}
.filters input[type=search]{font-size:14px;height:34px}
.more{display:flex;justify-content:center;margin-top:16px}
table.tbl{width:100%;border-collapse:separate;border-spacing:0;font-size:13px;border:1px solid var(--hair);border-radius:var(--r-panel);background:var(--card);overflow:hidden}
.tbl th{text-align:left;padding:10px 14px;border-bottom:1px solid var(--hair);background:var(--panel);font:500 12px/1 var(--font-ui);color:var(--muted);white-space:nowrap}
.tbl td{padding:10px 14px;border-bottom:1px solid var(--hair);vertical-align:middle}
.tbl tr:last-child td{border-bottom:0}
.tbl tbody tr:hover td{background:var(--raised)}
.tbl .nm{display:flex;align-items:center;gap:8px;font-weight:600;white-space:nowrap}
.tbl .nm a{color:var(--text)}
.tbl .acts{display:flex;gap:6px;justify-content:flex-end}
.tbl td.m{font-family:var(--font-ui);font-size:12.5px;color:var(--muted);max-width:220px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}

/* ---------------------------------------------------------------- note */
.note-title{margin:4px 0 16px;font:600 22px/1.3 var(--font-ui);letter-spacing:-.015em;text-wrap:balance;overflow-wrap:anywhere}
.props{display:grid;grid-template-columns:max-content minmax(0,1fr);gap:0;margin:0 0 28px;padding:8px 0;border-top:1px solid var(--hair);border-bottom:1px solid var(--hair);font-size:13px}
.props dt{display:flex;align-items:center;gap:8px;padding:6px 20px 6px 0;color:var(--muted)}
.props dt svg.i{width:14px;height:14px;color:var(--faint)}
.props dd{margin:0;padding:6px 0;min-width:0;overflow-wrap:anywhere}
.callouts{display:grid;gap:12px}
.callout{position:relative;border:1px solid var(--hair);border-radius:var(--r-panel);background:var(--card);padding:14px 16px;scroll-margin:24px}
.callout:focus-visible{outline-offset:2px}
.callout.mine{background:var(--panel)}
.callout.target{border-color:color-mix(in srgb,var(--accent) 60%,transparent);box-shadow:0 0 0 1px color-mix(in srgb,var(--accent) 35%,transparent)}
.co-h{display:flex;align-items:center;gap:8px;flex-wrap:wrap;min-width:0}
.co-h .to{color:var(--muted);font-size:12.5px}
.co-h .acts{margin-left:auto;display:flex;gap:4px}
.co-id{font:11px var(--font-mono);color:var(--faint)}
.co-re{display:flex;align-items:center;gap:6px;width:100%;margin:10px 0 0;padding:6px 10px;border:1px solid var(--hair);border-radius:var(--r-ctl);background:var(--panel);color:var(--muted);font:12.5px var(--font-ui);text-align:left;cursor:pointer;min-width:0}
.co-re:hover{border-color:var(--hair-strong);color:var(--text)}
.co-re span{overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.co-body{margin-top:10px;font-size:14px;line-height:1.6;max-width:76ch;overflow-wrap:anywhere}
.co-body p{margin:0 0 8px;white-space:pre-wrap}
.co-body p:last-child{margin-bottom:0}
.co-body code{padding:1px 5px;border-radius:var(--r-chip);background:var(--raised);font-size:12.5px}
.co-body pre{margin:8px 0;padding:12px 14px;border:1px solid var(--hair);border-radius:var(--r-ctl);background:var(--sunk);overflow:auto;font:12.5px/1.55 var(--font-mono)}
.co-f{display:flex;align-items:center;gap:8px;flex-wrap:wrap;margin-top:12px}
.composer{position:sticky;bottom:0;margin-top:24px;padding:12px;border:1px solid var(--hair-strong);border-radius:var(--r-panel);background:var(--card);box-shadow:var(--shadow);display:grid;gap:10px}
.composer .replying{display:flex;align-items:center;gap:8px;min-width:0;font-size:12.5px;color:var(--muted)}
.composer .replying .warn{flex:none;color:var(--danger)}
.composer textarea{min-height:72px}
.composer .bar{display:flex;align-items:center;gap:10px;flex-wrap:wrap}
.composer .hint{font-size:12px;color:var(--faint);white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.kv{display:grid;grid-template-columns:max-content minmax(0,1fr);gap:6px 16px;margin:0;font-size:12.5px}
.kv dt{color:var(--muted)}
.kv dd{margin:0;min-width:0;overflow-wrap:anywhere}
.fulltext{margin-top:8px;padding:12px 14px;border:1px solid var(--hair);border-radius:var(--r-ctl);background:var(--panel);white-space:pre-wrap;overflow-wrap:anywhere;font-size:13px;line-height:1.55;max-height:320px;overflow:auto}
.card{padding:16px 18px;border:1px solid var(--hair);border-radius:var(--r-panel);background:var(--card)}
.card+.card{margin-top:12px}
.card.held{border-color:color-mix(in srgb,var(--danger) 35%,var(--hair))}
.card .acts{display:flex;gap:8px;margin-top:14px}
.age{font:500 11.5px/1 var(--font-ui);padding:3px 7px;border-radius:10px;background:var(--raised);color:var(--muted);white-space:nowrap;align-self:start}
.age.a2{color:var(--danger)}
.age.a3{color:#fff;background:var(--danger)}

/* ---------------------------------------------------------------- inspector */
.insp{padding:0 0 24px}
.insp section{padding:16px;border-bottom:1px solid var(--hair)}
.insp h3{margin:0 0 12px;font:600 12.5px/1.2 var(--font-ui);color:var(--text);display:flex;align-items:center;gap:8px}
.insp h3 .n{margin-left:auto;color:var(--muted);font-weight:500}
.card-acts{display:flex;align-items:center;gap:8px;margin-top:12px}
.links{list-style:none;margin:0;padding:0;display:grid;gap:2px}
.links li{min-width:0}
.links button,.links a{display:flex;align-items:center;gap:8px;width:calc(100% + 12px);min-height:28px;padding:3px 6px;margin:0 -6px;border:0;border-radius:var(--r-chip);background:none;color:var(--text);cursor:pointer;text-align:left;font:12.5px var(--font-ui);min-width:0}
.links button:hover,.links a:hover{background:var(--raised);text-decoration:none}
.links .c{margin-left:auto;color:var(--faint);font-size:12px;flex:none}
.tl{list-style:none;margin:0;padding:0;display:grid;gap:0}
.tl li{position:relative;display:flex;justify-content:space-between;gap:10px;padding:4px 0 4px 18px;font-size:12.5px;color:var(--faint)}
.tl li::before{content:"";position:absolute;left:3px;top:10px;width:7px;height:7px;border-radius:50%;border:1.5px solid var(--hair-strong);background:var(--panel)}
.tl li+li::after{content:"";position:absolute;left:6.5px;top:-6px;height:14px;width:1px;background:var(--hair-strong)}
.tl b{font-weight:500;color:var(--muted)}
.tl .done::before{background:var(--ok);border-color:var(--ok)}.tl .done b{color:var(--text)}
.tl .now::before{border-color:var(--accent)}.tl .now b{color:var(--accent)}
.tl .bad::before{background:var(--danger);border-color:var(--danger)}.tl .bad b{color:var(--danger)}
.tl .na{opacity:.6}
.route-c{margin-top:12px}
.mini{display:block;width:100%;height:auto;margin:6px 0 10px}
.mini line{stroke:var(--hair-strong)}
.mini .n{fill:var(--h,var(--muted))}
.mini .n.off{fill:none;stroke:var(--muted);stroke-dasharray:2 2}
.mini .n.person{fill:var(--info)}.mini .n.conv{fill:var(--faint)}
.mini .busy{fill:none;stroke:var(--accent);stroke-width:1.5}
.mini text{fill:var(--text);font:10.5px var(--font-ui)}
.mini .c{fill:var(--muted)}
.mini .pk{cursor:pointer}
.mini .pk:hover text{text-decoration:underline}
.kbar{display:grid;grid-template-columns:minmax(8ch,max-content) minmax(0,1fr) 3ch;gap:8px;align-items:center;font-size:12px;margin-top:6px}
.kbar i{display:block;height:6px;border-radius:3px;background:var(--accent);opacity:.75}
.kbar span:last-child{text-align:right;color:var(--muted)}

/* ---------------------------------------------------------------- dialogs */
dialog{padding:0;border:1px solid var(--hair-strong);border-radius:12px;background:var(--card);color:var(--text);box-shadow:var(--shadow);max-width:min(600px,calc(100vw - 24px));width:100%;overscroll-behavior:contain}
dialog::backdrop{background:var(--scrim)}
dialog[open]{animation:dlgin var(--d2) var(--ease-out)}
.dlg{display:grid;gap:16px;padding:20px 22px}
.dlg h2{margin:0;font:600 16px/1.3 var(--font-ui)}
.dlg-b,.dlg-msg{display:grid;gap:10px}
.dlg p{margin:0}
.dlg .acts{display:flex;align-items:center;justify-content:flex-end;gap:8px}
.to-box{position:relative;display:flex;flex-wrap:wrap;align-items:center;gap:6px;min-height:36px;padding:3px 5px;border:1px solid var(--hair-strong);border-radius:var(--r-ctl);background:var(--bg)}
.to-box:focus-within{outline:2px solid color-mix(in srgb,var(--accent) 55%,transparent);border-color:var(--accent)}
.to-box input{flex:1;min-width:140px;border:0!important;background:transparent!important;outline:none!important;height:28px;padding:0 4px}
.to-chip{display:inline-flex;align-items:center;gap:2px;height:24px;padding:0 2px 0 8px;border:1px solid var(--hair-strong);border-radius:var(--r-chip);background:var(--raised);font-size:12.5px}
.to-chip button{display:grid;place-items:center;width:20px;height:20px;border:0;background:none;color:var(--muted);cursor:pointer;border-radius:var(--r-chip)}
.to-chip button:hover{color:var(--text);background:var(--hair)}
.suggest{position:absolute;left:-1px;right:-1px;top:calc(100% + 4px);z-index:3;margin:0;padding:4px;list-style:none;border:1px solid var(--hair-strong);border-radius:var(--r-ctl);background:var(--card);box-shadow:var(--shadow);max-height:240px;overflow:auto}
.suggest li{display:flex;align-items:center;gap:8px;min-height:32px;padding:3px 8px;border-radius:var(--r-chip);cursor:pointer;font-size:12.5px}
.suggest li[aria-selected=true]{background:var(--raised)}
.err{color:var(--danger);font-size:12.5px;min-height:1em}
.palette{margin-top:12vh;max-width:min(640px,calc(100vw - 24px))}
.pal-in{display:flex;align-items:center;gap:10px;padding:0 16px;border-bottom:1px solid var(--hair);color:var(--faint)}
.pal-in input{flex:1;height:52px;border:0!important;background:transparent!important;outline:none!important;font:15px var(--font-ui);padding:0;color:var(--text)}
.pal-list{list-style:none;margin:0;padding:6px;max-height:min(420px,56vh);overflow:auto}
.pal-g{padding:10px 10px 4px;font:500 12px/1 var(--font-ui);color:var(--faint)}
.pal-o{display:flex;align-items:center;gap:10px;min-height:36px;padding:4px 10px;border-radius:var(--r-ctl);cursor:pointer;color:var(--text)}
.pal-o svg.i{color:var(--muted)}
.pal-o[aria-selected=true]{background:var(--raised)}
.pal-o .l{flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.pal-o .hint{color:var(--faint);font-size:12px;max-width:45%;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.pal-o mark{background:none;color:var(--accent);padding:0}
.pal-f{display:flex;gap:16px;padding:10px 16px;border-top:1px solid var(--hair);font-size:12px;color:var(--faint)}
.keys{display:grid;grid-template-columns:max-content minmax(0,1fr);gap:10px 16px;align-items:center;font-size:13px}
.toasts{position:fixed;right:16px;bottom:calc(var(--status) + 14px);z-index:var(--z-toast);display:grid;gap:8px;justify-items:end;pointer-events:none}
.toast{display:flex;align-items:center;gap:10px;max-width:min(420px,calc(100vw - 32px));padding:10px 14px;border:1px solid var(--hair-strong);border-radius:var(--r-ctl);background:var(--card);box-shadow:var(--shadow);font:13px var(--font-ui);pointer-events:auto;animation:toastin var(--d2) var(--ease-out)}
.toast::before{content:"";flex:none;width:6px;height:6px;border-radius:50%;background:var(--ok)}
.toast.bad::before{background:var(--danger)}

@keyframes dlgin{from{opacity:0;transform:translateY(6px) scale(.99)}to{opacity:1;transform:none}}
@keyframes toastin{from{opacity:0;transform:translateY(6px)}to{opacity:1;transform:none}}
@keyframes shimmer{to{background-position:-200% 0}}
@keyframes busy{50%{opacity:0}}

/* ---------------------------------------------------------------- container: narrow panes */
@container pane (max-width:1040px){.tbl .c-ses{display:none}}
@container pane (max-width:1060px){.t-net,.t-agents,.t-convs{grid-column:1/-1;grid-row:auto}.t-stat{grid-column:span 4}}
@container pane (max-width:700px){.t-stat{grid-column:1/-1}.pairs{grid-template-columns:minmax(0,1fr)}.net-c{min-height:280px}}
@container pane (max-width:560px){.composer .hint{display:none}.need{grid-template-columns:minmax(0,1fr)}.ov-head{flex-direction:column;align-items:flex-start}.core{padding:16px}}
@container pane (max-width:760px){
.filters{grid-template-columns:1fr 1fr}
.filters .field:first-child{grid-column:1/-1}
.page,.page.ov{padding:24px 16px 56px}
.view-head{padding:16px 16px 12px}
.gwrap{margin:0 16px 16px}
.composer{position:static}
.tbl{border:0;background:none}
.tbl thead{display:none}
.tbl tr{display:grid;grid-template-columns:minmax(0,1fr) auto;gap:2px 10px;padding:10px 0;border-bottom:1px solid var(--hair)}
.tbl td{display:block;padding:0;border:0}
.tbl td.m{max-width:none;grid-column:1}
.tbl td.acts-c{grid-column:2;grid-row:1/span 3;align-self:center}
}

/* ---------------------------------------------------------------- viewport */
@media (max-width:1279px){
.app,.app.no-inspector{--inspector-w:0px}
.inspector{display:flex;position:fixed;right:0;top:0;bottom:var(--status);width:min(340px,92vw);z-index:var(--z-drawer);box-shadow:var(--shadow);transform:translateX(105%);visibility:hidden;transition:transform var(--d3) var(--ease-out),visibility 0s linear var(--d3)}
.app.no-inspector .inspector{display:flex}
.app.drawer-r .inspector{transform:none;visibility:visible;transition:transform var(--d3) var(--ease-out)}
}
@media (max-width:900px){:root{--explorer-w:228px}.statusbar .wide{display:none}}
@media (max-width:600px){
body{font-size:14px}
.app,.app.no-explorer{grid-template-columns:minmax(0,1fr);grid-template-rows:minmax(0,1fr) calc(56px + env(safe-area-inset-bottom));grid-template-areas:"ws" "ribbon";--explorer-w:0px}
.statusbar{display:none}
.ribbon{flex-direction:row;justify-content:space-around;gap:0;padding:4px 4px env(safe-area-inset-bottom);border-right:0;border-top:1px solid var(--hair)}
.brand,.rb-gap,.ribbon button.rb,.rb[data-view=search]{display:none}
.rb{width:auto;flex:1;height:48px;display:flex;flex-direction:column;gap:3px;justify-content:center;align-items:center}
.rb-l{position:static;opacity:1;transform:none;padding:0;background:none;color:inherit;font-size:10px}
.badge-n{top:2px;right:calc(50% - 22px)}
.explorer{display:flex;position:fixed;left:0;top:0;bottom:0;width:min(320px,86vw);z-index:var(--z-drawer);box-shadow:var(--shadow);transform:translateX(-105%);visibility:hidden;transition:transform var(--d3) var(--ease-out),visibility 0s linear var(--d3)}
.app.no-explorer .explorer{display:flex}
.app.drawer-l .explorer{transform:none;visibility:visible;transition:transform var(--d3) var(--ease-out)}
.inspector{bottom:0}
.tb.mob{display:grid}
.tb.desk{display:none}
.tab{min-width:124px}
.toasts{bottom:calc(66px + env(safe-area-inset-bottom));right:10px}
.palette{margin-top:6vh}
}
/* touch: 16 px inputs (no zoom on focus) and 44 px targets */
@media (pointer:coarse){
:root{--tabbar:44px;--status:40px}
input[type=text],input[type=search],input:not([type]),select,textarea{font-size:16px;min-height:44px}
.btn,.btn.sm,.seg button,.ti,.tree details>summary,.links button,.links a,.pal-o,.suggest li,.glist button,.check,.xn,.sb{min-height:44px}
.btn.icon,.btn.sm.icon,.xn{min-width:44px}
.tb{width:44px;height:44px}
.tab .x{width:36px;height:36px;opacity:1}
input[type=checkbox]{width:22px;height:22px}
}
@media (prefers-reduced-motion:reduce){
*,*::before,*::after{animation-duration:1ms!important;animation-iteration-count:1!important;transition-duration:1ms!important;scroll-behavior:auto!important}
}
@media (forced-colors:active){.st,.hg,.kcode,.pill,.need-k,.split i{forced-color-adjust:none}}
`;

// Long custom-property names read well here; the served sheet uses short ones, and so do the
// script's lookups (app.ts maps its "--name" literals through the same table).
const NAMES =
  "font-mono font-ui hair-strong hair ease-out ease-in r-chip r-ctl r-panel muted text raised accent-fill on-accent accent info ok warn danger sunk panel card shadow faint scrim explorer-w inspector-w tabbar ribbon status".split(
    " ",
  );
// Short names skip any the sheet already uses (--h, --k, --d1, …).
const taken = new Set(SOURCE.match(/--[\w-]+/g));
const ids = [...Array(80).keys()]
  .map((i) => `--${(i + 10).toString(36)}`)
  .filter((n) => !taken.has(n));
export const SHORT = new Map(NAMES.map((n, i) => [`--${n}`, ids[i] as string]));
const short = (s: string) => s.replace(/--[a-z][a-z-]*/g, (n) => SHORT.get(n) ?? n);

// Comments and line breaks are for reading the source only.
export const CSS = short(SOURCE.replace(/\/\*[^*]*\*\//g, "").replace(/\n+/g, ""));
