const net = require("node:net");

function forceLoopbackListenArgs(args) {
  const next = [...args];
  if (next.length === 0) return [0, "127.0.0.1"];
  const first = next[0];
  if (typeof first === "function") return [0, "127.0.0.1", first];
  if (typeof first === "number" || (typeof first === "string" && /^\s*\d+\s*$/.test(first))) {
    next[0] = Number(first);
    if (typeof next[1] === "string" || next[1] == null) next[1] = "127.0.0.1";
    else next.splice(1, 0, "127.0.0.1");
    return next;
  }
  if (first && typeof first === "object" && !("path" in first) && !("fd" in first)) {
    const { ipv6Only: _ipv6Only, ...rest } = first;
    next[0] = { ...rest, host: "127.0.0.1" };
  }
  return next;
}

if (process.env.IMSG_FORCE_LOOPBACK === "1") {
  const originalListen = net.Server.prototype.listen;
  net.Server.prototype.listen = function listen(...args) {
    return originalListen.apply(this, forceLoopbackListenArgs(args));
  };
}

module.exports = { forceLoopbackListenArgs };
