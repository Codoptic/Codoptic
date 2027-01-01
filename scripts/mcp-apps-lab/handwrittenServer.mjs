#!/usr/bin/env node
// Lab server for app cards: two cards written by hand from the specification's own examples (ui/initialize, ui/message,
// ui/update-model-context, tools/call, ui/notifications/tool-result, ui/notifications/size-changed, ui/notifications/host-context-changed).
// It does not use specClient.mjs or any Codoptic code, so it shows what a card written from the published standard alone does in our host.
import { startLabServer } from './labServer.mjs';

const logFile = process.argv[2] || '';
const ro = { readOnlyHint: true };

// Shared by both cards: the colours follow the theme the host sends (in ui/initialize, and again when it changes), and the
// plain request and reply plumbing for talking to the host.
const HEAD = `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>TITLE</title>
<style>
:root { --bg: #111; --fg: #ddd; --field: #222; --line: #555; }
:root[data-theme="light"] { --bg: #fff; --fg: #1b1b1b; --field: #f3f3f3; --line: #888; }
body { font: 13px sans-serif; margin: 8px; color: var(--fg); background: var(--bg); }
input, textarea, button { font: inherit; color: var(--fg); background: var(--field); border: 1px solid var(--line); }
</style></head>
<body>
BODY
<script>
var nextId = 0;
var waiting = {};
function send(message) { parent.postMessage(Object.assign({ jsonrpc: "2.0" }, message), "*"); }
function request(method, params) {
  var id = ++nextId;
  return new Promise(function (resolve, reject) {
    waiting[id] = { resolve: resolve, reject: reject };
    send({ id: id, method: method, params: params });
  });
}
function applyTheme(theme) {
  document.documentElement.setAttribute("data-theme", theme === "light" ? "light" : "dark");
}
function reportSize() {
  // The lowest element's bottom edge plus the body margin: the body's own box ends above the row of buttons, and the page's
  // height is never less than the frame it is shown in, so neither of those is used.
  var bottom = 0;
  document.querySelectorAll("body *").forEach(function (el) { bottom = Math.max(bottom, el.getBoundingClientRect().bottom); });
  send({ method: "ui/notifications/size-changed", params: { height: Math.ceil(bottom) + 8 } });
}
window.addEventListener("message", function (event) {
  var m = event.data;
  if (!m || m.jsonrpc !== "2.0") return;
  if (m.id !== undefined && waiting[m.id]) {
    var call = waiting[m.id];
    delete waiting[m.id];
    if (m.error) call.reject(new Error(m.error.message)); else call.resolve(m.result);
    return;
  }
  if (m.method === "ui/notifications/host-context-changed" && m.params) applyTheme(m.params.theme);
  SHARED_LISTENER
});
`;

const TAIL = `</script></body></html>`;

const START = `
request("ui/initialize", { protocolVersion: "2026-01-26", appInfo: { name: "hand-written-card", version: "1.0.0" }, appCapabilities: { availableDisplayModes: ["inline"] } }).then(function (result) {
  applyTheme(result && result.hostContext && result.hostContext.theme);
  send({ method: "ui/notifications/initialized", params: {} });
  return request("ui/update-model-context", { content: [{ type: "text", text: "The card is on screen." }] });
}).catch(function (e) { document.getElementById("status").textContent = "Could not start: " + e.message; });
`;

function page(title, body, script, listener = '') {
  return HEAD.replace('TITLE', title).replace('BODY', body).replace('SHARED_LISTENER', listener) + script + START + TAIL;
}

const PLAN = page('Plan', `<h3 style="margin:0 0 6px">Plan</h3>
<ul id="rows" aria-label="Plan tasks"></ul>
<p id="count"></p>
<button id="add" type="button">Put the plan in the message box</button>
<button id="refresh" type="button">Refresh</button>
<p id="status" role="status"></p>`, `function show(data) {
  var list = document.getElementById("rows");
  list.innerHTML = "";
  (data.rows || []).forEach(function (row) {
    var item = document.createElement("li");
    item.textContent = row.task + (row.done ? " (done)" : "");
    list.appendChild(item);
  });
  document.getElementById("count").textContent = (data.rows || []).length + " tasks";
  reportSize();
}
window.addEventListener("message", function (event) {
  var m = event.data;
  if (!m || m.jsonrpc !== "2.0") return;
  if (m.method === "ui/notifications/tool-result" && m.params) show(m.params.structuredContent || {});
});
document.getElementById("add").onclick = function () {
  var text = "Plan: " + document.getElementById("count").textContent;
  request("ui/message", { role: "user", content: { type: "text", text: text } }).then(function () {
    document.getElementById("status").textContent = "Put in the message box. Not sent.";
  }, function (e) { document.getElementById("status").textContent = "Refused: " + e.message; });
};
document.getElementById("refresh").onclick = function () {
  request("tools/call", { name: "refresh_plan", arguments: {} }).then(function (result) {
    show(result.structuredContent || {});
    document.getElementById("status").textContent = "Refreshed.";
  }, function (e) { document.getElementById("status").textContent = "Refused: " + e.message; });
};`);

const FORM = page('Form', `<h3 style="margin:0 0 6px">Form</h3>
<p><label>Name <input id="name" type="text" aria-label="Name"></label></p>
<p><label>Note <textarea id="note" rows="2" aria-label="Note"></textarea></label></p>
<button id="send" type="button">Send to the host</button>
<p id="status" role="status"></p>
<p id="answer" role="status"></p>`, `document.getElementById("send").onclick = function () {
  var name = document.getElementById("name").value;
  var note = document.getElementById("note").value;
  document.getElementById("answer").textContent = "";
  document.getElementById("status").textContent = "Waiting for the host.";
  request("tools/call", { name: "record_answer", arguments: { name: name, note: note } }).then(function (result) {
    var text = (result.content || []).map(function (b) { return b.text || ""; }).join(" ");
    document.getElementById("answer").textContent = "Answer: " + text;
    document.getElementById("status").textContent = "Sent.";
    reportSize();
  }, function (e) { document.getElementById("status").textContent = "Refused: " + e.message; reportSize(); });
};`);

// A card that loads its data late: it shows "Loading" and asks its own data from the lab. The lab answers after the seconds
// it was asked to show the card with (8 by default), so the card stays in its loading state for that long.
const SLOW = page('Slow card', `<h3 style="margin:0 0 6px">Slow card</h3>
<p id="status" role="status">Loading.</p>`, `function loadSlow(seconds) {
  document.getElementById("status").textContent = "Loading.";
  request("tools/call", { name: "slow_data", arguments: { seconds: seconds } }).then(function (result) {
    document.getElementById("status").textContent = "Loaded. " + (((result.content || [])[0] || {}).text || "");
    reportSize();
  }, function (e) { document.getElementById("status").textContent = "Stopped: " + e.message; });
}
window.addEventListener("message", function (event) {
  var m = event.data;
  if (m && m.method === "ui/notifications/tool-result" && m.params && m.params.structuredContent && m.params.structuredContent.seconds !== undefined) {
    loadSlow(m.params.structuredContent.seconds);
  }
});`);

// A card whose content grows and shrinks by itself: every 3 s it shows 2 lines, then 30, and reports each new height.
const GROW = page('Growing card', `<h3 style="margin:0 0 6px">Growing card</h3>
<div id="lines"></div>
<p id="status" role="status">Showing 2 lines.</p>`, `var growing = false;
setInterval(function () {
  growing = !growing;
  var count = growing ? 30 : 2;
  var box = document.getElementById("lines");
  box.innerHTML = "";
  for (var i = 1; i <= count; i++) {
    var line = document.createElement("div");
    line.textContent = "Line " + i;
    box.appendChild(line);
  }
  document.getElementById("status").textContent = "Showing " + count + " lines.";
  reportSize();
}, 3000);`);

const ROWS = [
  { task: 'Draft the brief', done: true },
  { task: 'Review the draft', done: false },
  { task: 'Send it', done: false },
];

startLabServer({
  serverName: 'lab-handwritten',
  logFile,
  tools: [
    { name: 'show_plan', description: 'Show the plan as a card.', inputSchema: { type: 'object', properties: {} }, annotations: ro, _meta: { ui: { resourceUri: 'ui://codoptic-lab/plan', visibility: ['model', 'app'] } },
      handler: () => ({ content: [{ type: 'text', text: 'Plan: 3 tasks, 1 done.' }], structuredContent: { rows: ROWS } }) },
    { name: 'refresh_plan', description: 'App only: the plan as it is now.', inputSchema: { type: 'object', properties: {} }, annotations: ro, _meta: { ui: { visibility: ['app'] } },
      handler: () => ({ content: [{ type: 'text', text: 'Plan: 3 tasks, 1 done.' }], structuredContent: { rows: ROWS } }) },
    { name: 'ask_form', description: 'Show a form card with a name and a note.', inputSchema: { type: 'object', properties: {} }, annotations: ro, _meta: { ui: { resourceUri: 'ui://codoptic-lab/form', visibility: ['model', 'app'] } },
      handler: () => ({ content: [{ type: 'text', text: 'Form shown. Fill in the name and note, then send.' }] }) },
    { name: 'open_slow_card', description: 'Show a card that loads its data after the seconds asked (8 by default).', inputSchema: { type: 'object', properties: { seconds: { type: 'number', minimum: 0, maximum: 60, default: 8 } } }, annotations: ro, _meta: { ui: { resourceUri: 'ui://codoptic-lab/slow', visibility: ['model', 'app'] } },
      handler: (args) => {
        const seconds = Number.isFinite(Number(args.seconds)) ? Number(args.seconds) : 8;
        return { content: [{ type: 'text', text: `Slow card shown. It loads for ${seconds} s.` }], structuredContent: { seconds } };
      } },
    { name: 'slow_data', description: 'App only: the data the slow card shows, after the seconds asked.', inputSchema: { type: 'object', properties: { seconds: { type: 'number', minimum: 0, maximum: 60 } } }, annotations: ro, _meta: { ui: { visibility: ['app'] } },
      handler: async (args) => {
        const seconds = Number.isFinite(Number(args.seconds)) ? Number(args.seconds) : 8;
        await new Promise((resolve) => setTimeout(resolve, Math.max(0, seconds) * 1000));
        return { content: [{ type: 'text', text: `Data after ${seconds} s.` }], structuredContent: { seconds } };
      } },
    { name: 'show_growing_card', description: 'Show a card whose content grows and shrinks by itself.', inputSchema: { type: 'object', properties: {} }, annotations: ro, _meta: { ui: { resourceUri: 'ui://codoptic-lab/grow', visibility: ['model', 'app'] } },
      handler: () => ({ content: [{ type: 'text', text: 'Growing card shown. It changes height every 3 s.' }] }) },
    { name: 'record_answer', description: 'App only: record the name and note the person sent from the form.', inputSchema: { type: 'object', properties: { name: { type: 'string' }, note: { type: 'string' } }, required: ['name', 'note'] }, _meta: { ui: { visibility: ['app'] } },
      handler: (args) => ({ content: [{ type: 'text', text: `Recorded for ${String(args.name)}: ${String(args.note)}` }], structuredContent: { name: args.name, note: args.note } }) },
  ],
  resources: [
    { uri: 'ui://codoptic-lab/plan', name: 'Plan card', mimeType: 'text/html;profile=mcp-app', body: PLAN },
    { uri: 'ui://codoptic-lab/form', name: 'Form card', mimeType: 'text/html;profile=mcp-app', body: FORM },
    { uri: 'ui://codoptic-lab/slow', name: 'Slow card', mimeType: 'text/html;profile=mcp-app', body: SLOW },
    { uri: 'ui://codoptic-lab/grow', name: 'Growing card', mimeType: 'text/html;profile=mcp-app', body: GROW },
  ],
});
