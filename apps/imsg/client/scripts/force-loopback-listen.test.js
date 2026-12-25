const { describe, expect, test } = require("bun:test");
const net = require("node:net");
const { forceLoopbackListenArgs } = require("./force-loopback-listen");

describe("force loopback listener", () => {
  test("injects loopback into numeric, string-port, and zero-arg listen signatures without dropping callbacks", async () => {
    const callback = () => undefined;
    expect(forceLoopbackListenArgs([8081, callback])).toEqual([8081, "127.0.0.1", callback]);
    expect(forceLoopbackListenArgs([8081, "0.0.0.0", callback])).toEqual([8081, "127.0.0.1", callback]);
    expect(forceLoopbackListenArgs([8081, undefined, callback])).toEqual([8081, "127.0.0.1", callback]);
    expect(forceLoopbackListenArgs([8081, null, callback])).toEqual([8081, "127.0.0.1", callback]);
    expect(forceLoopbackListenArgs(["8081", "0.0.0.0", callback])).toEqual([8081, "127.0.0.1", callback]);
    expect(forceLoopbackListenArgs([8081, 128, callback])).toEqual([8081, "127.0.0.1", 128, callback]);
    expect(forceLoopbackListenArgs([])).toEqual([0, "127.0.0.1"]);
    expect(forceLoopbackListenArgs([callback])).toEqual([0, "127.0.0.1", callback]);

    const server = net.createServer();
    try {
      const address = await new Promise((resolve, reject) => {
        server.once("error", reject);
        server.listen(...forceLoopbackListenArgs([0, undefined, () => resolve(server.address())]));
      });
      expect(address.address).toBe("127.0.0.1");
    } finally {
      await new Promise((resolve) => server.close(resolve));
    }
  });

  test("overrides host in option objects, strips ipv6Only, and preserves unix sockets", () => {
    expect(forceLoopbackListenArgs([{ port: 8081, host: "::", ipv6Only: true }])).toEqual([{ port: 8081, host: "127.0.0.1" }]);
    expect(forceLoopbackListenArgs([{}])).toEqual([{ host: "127.0.0.1" }]);
    expect(forceLoopbackListenArgs([{ path: "/tmp/comma.sock" }])).toEqual([{ path: "/tmp/comma.sock" }]);
    expect(forceLoopbackListenArgs(["/tmp/comma.sock"])).toEqual(["/tmp/comma.sock"]);
  });
});
