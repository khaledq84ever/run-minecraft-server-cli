// Preload: the internet is up (any general name resolves to a documentation address, 203.0.113.1, so nothing real
// is contacted), but bore.pub's own name fails to look up — what a broken delegation on bore.pub looks like from
// this computer. Proves a tunnel problem is not reported as "No internet".
import dns from "node:dns";

const fail = (host) => Object.assign(new Error(`getaddrinfo ENOTFOUND ${host}`), { code: "ENOTFOUND" });

dns.promises.lookup = async (host, ...rest) => {
  if (String(host).toLowerCase() === "bore.pub") throw fail(host);
  return rest[0]?.all ? [{ address: "203.0.113.1", family: 4 }] : { address: "203.0.113.1", family: 4 };
};

dns.lookup = function lookup(host, ...rest) {
  const cb = rest.at(-1);
  if (String(host).toLowerCase() === "bore.pub") return process.nextTick(() => cb(fail(host)));
  process.nextTick(() => (rest[0]?.all ? cb(null, [{ address: "203.0.113.1", family: 4 }]) : cb(null, "203.0.113.1", 4)));
};
