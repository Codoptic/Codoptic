// Shared by the lab cards. // A hand-written client for the MCP Apps wire format (apps.mdx, 2026-01-26): the handshake, then JSON-RPC requests to the host.
// It is written from the specification, not from the host, so it is the same client a real card would carry.
export const SPEC_CLIENT = `
var __seq = 0, __wait = {}, onToolResult = null;
function rpc(method, params) {
  var id = ++__seq;
  return new Promise(function (resolve, reject) {
    __wait[id] = { resolve: resolve, reject: reject };
    parent.postMessage({ jsonrpc: "2.0", id: id, method: method, params: params || {} }, "*");
  });
}
window.addEventListener("message", function (e) {
  if (e.source !== parent) return;
  var m = e.data;
  if (!m || m.jsonrpc !== "2.0") return;
  if (m.id != null && __wait[m.id]) {
    var w = __wait[m.id]; delete __wait[m.id];
    if (m.error) w.reject(new Error(m.error.message || "refused")); else w.resolve(m.result);
    return;
  }
  if (m.method === "ui/notifications/tool-result" && onToolResult) onToolResult(m.params);
});
rpc("ui/initialize", { protocolVersion: "2026-01-26", appInfo: { name: "lab", version: "1" }, appCapabilities: {} }).then(function () {
  parent.postMessage({ jsonrpc: "2.0", method: "ui/notifications/initialized", params: {} }, "*");
});
`;

