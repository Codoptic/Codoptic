#!/usr/bin/env node
// Lab server for app cards: one card written by hand from the specification's own examples (ui/initialize, ui/message,
// ui/update-model-context, tools/call, ui/notifications/tool-result, ui/notifications/size-changed). It does not use specClient.mjs
// or any Codoptic code, so it shows what a card written from the published standard alone does in our host.
import { startLabServer } from './labServer.mjs';

const logFile = process.argv[2] || '';
const ro = { readOnlyHint: true };
const PLAN = `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Plan</title></head>
<body style="font:13px sans-serif;margin:8px;color:#ddd;background:#111">
<h3 style="margin:0 0 6px">Plan</h3>
<ul id="rows" aria-label="Plan tasks"></ul>
<p id="count"></p>
<button id="add" type="button">Put the plan in the message box</button>
<button id="refresh" type="button">Refresh</button>
<p id="status" role="status"></p>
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
function show(data) {
  var list = document.getElementById("rows");
  list.innerHTML = "";
  (data.rows || []).forEach(function (row) {
    var item = document.createElement("li");
    item.textContent = row.task + (row.done ? " (done)" : "");
    list.appendChild(item);
  });
  document.getElementById("count").textContent = (data.rows || []).length + " tasks";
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
};
request("ui/initialize", { protocolVersion: "2026-01-26", appInfo: { name: "hand-written-plan", version: "1.0.0" }, appCapabilities: { availableDisplayModes: ["inline"] } }).then(function () {
  send({ method: "ui/notifications/initialized", params: {} });
  return request("ui/update-model-context", { content: [{ type: "text", text: "The plan card shows its tasks." }] });
}).catch(function (e) { document.getElementById("status").textContent = "Could not start: " + e.message; });
</script></body></html>`;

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
  ],
  resources: [{ uri: 'ui://codoptic-lab/plan', name: 'Plan card', mimeType: 'text/html;profile=mcp-app', body: PLAN }],
});
