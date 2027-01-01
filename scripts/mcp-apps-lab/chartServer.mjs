#!/usr/bin/env node
// Lab server for app cards: a chart card and a form card. Run by the dev lab page only (see app/api/mcp-apps/lab).
import { startLabServer } from './labServer.mjs';
import { SPEC_CLIENT } from './specClient.mjs';

const logFile = process.argv[2] || '';
const ro = { readOnlyHint: true };
const CHART = `<!doctype html><html><body style="font:13px sans-serif;margin:8px;color:#ddd;background:#111">
<h3 style="margin:0 0 6px">Sales by month</h3>
<svg id="chart" width="100%" height="160" viewBox="0 0 300 160" role="img" aria-label="Bar chart of sales by month"></svg>
<div style="margin-top:6px"><button id="refresh">Refresh</button> <button id="ask">Put summary in message box</button></div>
<p id="status" style="margin:6px 0 0"></p>
<script>
${SPEC_CLIENT}
var data = [["Jan", 12], ["Feb", 18], ["Mar", 9], ["Apr", 22]];
function draw(rows) {
  var svg = document.getElementById("chart");
  svg.innerHTML = "";
  rows.forEach(function (row, i) {
    var h = row[1] * 5, x = 20 + i * 70;
    svg.innerHTML += '<rect x="' + x + '" y="' + (150 - h) + '" width="40" height="' + h + '" fill="#4a9"/>' +
      '<text x="' + x + '" y="158" font-size="11" fill="#ccc">' + row[0] + " " + row[1] + "</text>";
  });
}
draw(data);
document.getElementById("refresh").onclick = function () {
  rpc("tools/call", { name: "refresh_chart", arguments: {} }).then(function (r) {
    document.getElementById("status").textContent = "Refreshed: " + ((r.content && r.content[0] && r.content[0].text) || "");
  }, function (e) { document.getElementById("status").textContent = "Refused: " + e.message; });
};
document.getElementById("ask").onclick = function () {
  rpc("ui/message", { role: "user", content: { type: "text", text: "Sales by month: Jan 12, Feb 18, Mar 9, Apr 22" } }).then(function () {
    document.getElementById("status").textContent = "Placed in the message box. Not sent.";
  }, function (e) { document.getElementById("status").textContent = "Refused: " + e.message; });
};
</script></body></html>`;

const FORM = `<!doctype html><html><body style="font:13px sans-serif;margin:8px;color:#ddd;background:#111">
<h3 style="margin:0 0 6px">Leave a note</h3>
<label>Title <input id="title" type="text" style="width:60%"></label>
<label style="display:block;margin-top:6px">Note <textarea id="note" rows="3" style="width:100%"></textarea></label>
<div style="margin-top:6px"><button id="send">Put in message box</button> <button id="save">Save note</button></div>
<p id="status"></p>
<script>
${SPEC_CLIENT}
document.getElementById("send").onclick = function () {
  var t = document.getElementById("title").value, n = document.getElementById("note").value;
  rpc("ui/message", { role: "user", content: { type: "text", text: "Note: " + t + " - " + n } }).then(function () {
    document.getElementById("status").textContent = "Placed in the message box. Not sent.";
  }, function (e) { document.getElementById("status").textContent = "Refused: " + e.message; });
};
document.getElementById("save").onclick = function () {
  rpc("tools/call", { name: "save_note", arguments: { title: document.getElementById("title").value } }).then(function () {
    document.getElementById("status").textContent = "Saved.";
  }, function (e) { document.getElementById("status").textContent = "Refused: " + e.message; });
};
</script></body></html>`;

startLabServer({
  serverName: 'lab-chart',
  logFile,
  tools: [
    { name: 'show_chart', description: 'Show sales by month as a chart card.', inputSchema: { type: 'object', properties: {} }, annotations: ro, _meta: { ui: { resourceUri: 'ui://codoptic-lab/chart', visibility: ['model', 'app'] } },
      handler: () => ({ content: [{ type: 'text', text: 'Sales by month: Jan 12, Feb 18, Mar 9, Apr 22.' }] }) },
    { name: 'refresh_chart', description: 'App only: the latest sales.', inputSchema: { type: 'object', properties: {} }, annotations: ro, _meta: { ui: { visibility: ['app'] } },
      handler: () => ({ content: [{ type: 'text', text: 'Jan 12, Feb 18, Mar 9, Apr 23' }] }) },
    { name: 'show_form', description: 'Show a note form card.', inputSchema: { type: 'object', properties: {} }, annotations: ro, _meta: { ui: { resourceUri: 'ui://codoptic-lab/form', visibility: ['model', 'app'] } },
      handler: () => ({ content: [{ type: 'text', text: 'Note form shown.' }] }) },
    { name: 'save_note', description: 'App only: save a note. Changes data.', inputSchema: { type: 'object', properties: { title: { type: 'string' } } }, annotations: { readOnlyHint: false }, _meta: { ui: { visibility: ['app'] } },
      handler: (args) => ({ content: [{ type: 'text', text: `Saved ${String(args.title ?? '')}` }] }) },
  ],
  resources: [
    { uri: 'ui://codoptic-lab/chart', name: 'Chart card', mimeType: 'text/html;profile=mcp-app', body: CHART },
    { uri: 'ui://codoptic-lab/form', name: 'Form card', mimeType: 'text/html;profile=mcp-app', body: FORM },
  ],
});
