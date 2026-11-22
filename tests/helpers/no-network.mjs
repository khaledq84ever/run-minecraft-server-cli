// Preload (node --import) that takes the internet away: fetch, DNS lookups and connections to anything but this
// computer fail the way they do with no connection (ENOTFOUND / ENETUNREACH). Each attempt is written to
// NO_NET_LOG (one line: pid, what, where), so a test can prove a command made no network call at all.
// NO_NET_BACK: once this file exists "the internet is back" for DNS: names resolve (to a documentation address,
// 203.0.113.1, so nothing real is contacted); fetch and connections stay blocked.
import { appendFileSync, existsSync } from "node:fs";
import dns from "node:dns";
import net from "node:net";

const log = process.env.NO_NET_LOG;
const note = (what) => { if (log) appendFileSync(log, `${process.pid} ${what}\n`); };
const local = (host) => host === undefined || /^(127\.|::1$|::ffff:127\.|localhost$)/i.test(String(host));
const offline = (code, host) => Object.assign(new Error(`${code === "ENOTFOUND" ? "getaddrinfo" : "connect"} ${code} ${host}`), { code });

globalThis.fetch = async (input) => {
  const u = new URL(String(input));
  note(`fetch ${u.href}`);
  throw new TypeError("fetch failed", { cause: offline("ENOTFOUND", u.hostname) });
};

const back = () => Boolean(process.env.NO_NET_BACK && existsSync(process.env.NO_NET_BACK));
const lookup = dns.lookup;
dns.lookup = function (host, ...rest) {
  if (local(host)) return lookup.call(this, host, ...rest);
  note(`dns ${host}`);
  const cb = rest.at(-1);
  if (back()) return process.nextTick(() => (rest[0]?.all ? cb(null, [{ address: "203.0.113.1", family: 4 }]) : cb(null, "203.0.113.1", 4)));
  process.nextTick(() => cb(offline("ENOTFOUND", host)));
};
const plookup = dns.promises.lookup;
dns.promises.lookup = async (host, ...rest) => {
  if (local(host)) return plookup(host, ...rest);
  note(`dns ${host}`);
  if (back()) return rest[0]?.all ? [{ address: "203.0.113.1", family: 4 }] : { address: "203.0.113.1", family: 4 };
  throw offline("ENOTFOUND", host);
};

const connect = net.Socket.prototype.connect;
net.Socket.prototype.connect = function (...args) {
  const a = Array.isArray(args[0]) ? args[0] : args; // net.createConnection passes its normalised arguments
  const o = a[0] !== null && typeof a[0] === "object" ? a[0] : { port: a[0], host: typeof a[1] === "string" ? a[1] : undefined };
  if (o.path || local(o.host)) return connect.apply(this, args);
  note(`connect ${o.host}:${o.port}`);
  process.nextTick(() => this.destroy(offline("ENETUNREACH", o.host)));
  return this;
};
