/**
 * The small script inside every card. It is the card's only way to talk to Codoptic: JSON-RPC 2.0 messages to the parent
 * window, each carrying the card's nonce. The host checks the nonce and the source of every message, so a page that has
 * navigated away (which loses the nonce) cannot speak for the card. Written as a string so the host can check its hash.
 *
 * The card sees: codoptic.callTool(name, args), codoptic.sendText(text), codoptic.requestNetwork(host), codoptic.on(method, fn).
 * Every answer from the host is data. The bridge never evaluates anything it is sent.
 */
export const BRIDGE_TEMPLATE = `(function () {
  var NONCE = "__NONCE__";
  var parent = window.parent;
  var seq = 0;
  var waiting = {};
  var listeners = {};
  function post(message) {
    message.jsonrpc = "2.0";
    message.nonce = NONCE;
    parent.postMessage(message, "*");
  }
  function ask(method, params) {
    return new Promise(function (resolve, reject) {
      var id = ++seq;
      waiting[id] = { resolve: resolve, reject: reject };
      post({ id: id, method: method, params: params || {} });
    });
  }
  window.addEventListener("message", function (event) {
    if (event.source !== parent) return;
    var m = event.data;
    if (!m || m.jsonrpc !== "2.0" || m.nonce !== NONCE) return;
    if (m.id != null && waiting[m.id]) {
      var w = waiting[m.id];
      delete waiting[m.id];
      if (m.error) w.reject(new Error(String(m.error.message || "refused")));
      else w.resolve(m.result);
      return;
    }
    if (m.method && listeners[m.method]) {
      listeners[m.method].forEach(function (fn) { try { fn(m.params || {}); } catch (e) {} });
    }
  });
  window.addEventListener("pagehide", function () { post({ method: "ui/notifications/gone", params: {} }); });
  window.codoptic = {
    callTool: function (name, args) { return ask("tools/call", { name: String(name), arguments: args || {} }); },
    sendText: function (text) { return ask("ui/message", { text: String(text) }); },
    requestNetwork: function (host) { return ask("ui/request-network", { host: String(host) }); },
    on: function (method, fn) { (listeners[method] = listeners[method] || []).push(fn); }
  };
  post({ method: "ui/notifications/initialized", params: {} });
})();`;

/** The bridge with this card's nonce in it. The nonce is hex, so it cannot end the string it sits in. */
export function bridgeFor(nonce: string): string {
  if (!/^[a-f0-9]{16,64}$/.test(nonce)) throw new Error('a card nonce must be 16 to 64 hex characters');
  return BRIDGE_TEMPLATE.replace('__NONCE__', nonce);
}
