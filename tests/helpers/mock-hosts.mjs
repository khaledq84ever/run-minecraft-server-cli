// Preload (node --import) that replaces fetch with stand-ins for every host mc-local downloads from — Paper,
// Mojang, Fabric, Purpur, NeoForge, Forge and Adoptium — so install/java can be exercised thousands of times without touching
// the real ones. MOCK_FAULT makes them misbehave the way real hosts and connections do:
//   drop-once / drop-always        the jar download breaks off after 100 KB
//   corrupt-once / corrupt-always  the jar arrives complete but with the wrong bytes
//   stall                          the jar download stops sending and never finishes
//   http500-once / http500-always  the first / every request answers HTTP 500
//   api-garbage                    the APIs answer 200 with an HTML page instead of JSON
//   api-empty                      the APIs answer with valid but empty JSON
//   html-jar                       the jar URL answers 200 with an HTML error page
//   empty-jar                      the jar URL answers 200 with no bytes
//   offline                        every request fails like a missing connection
//   java-drop-once / java-corrupt-always / java-bad-archive   the same for the Java archive
//   down:<host>[,<host>…]          those hosts answer HTTP 503 to everything (one host down, its official second source up)
//   garbage:<host>[,<host>…]       those hosts answer 200 with an HTML page (a proxy or a broken front-end)
// MOCK_JAVA_TGZ is the archive handed out as "Java" (a .tar.gz with bin/java inside).
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";

const fault = process.env.MOCK_FAULT || "";
export const LATEST = "26.3";
export const VERSIONS = ["1.21.1", "1.21.11", LATEST];
/** NeoForge releases (with a beta and a snapshot alpha that must be skipped): 1.21.1, 1.21.11 and 26.3. */
export const NEOFORGE = ["21.1.208", "21.1.209", "21.11.48", "26.3.0.0-alpha.1+snapshot-1", "26.3.0.112", "26.3.0.113", "26.3.0.114-beta"];
/** Forge promotions: 1.16.5 is too old for mc-local; 1.21.1 has a recommended build older than its latest. */
export const FORGE = { "1.16.5-recommended": "36.2.34", "1.21.1-latest": "52.1.5", "1.21.1-recommended": "52.1.0", "1.21.11-latest": "61.2.5", "26.3-latest": "66.1.9" };
const hash = (algo, buf) => createHash(algo).update(buf).digest("hex");
const hostsOf = (prefix) => (fault.startsWith(prefix) ? fault.slice(prefix.length).split(",") : []);
const down = hostsOf("down:");
const garbage = hostsOf("garbage:");

/** The jar a type+version serves: a real zip signature, then bytes that differ per type and version. */
export function jarFor(type, version) {
  const jar = Buffer.alloc(300_000, `${type}-${version};`);
  jar.set([0x50, 0x4b, 0x03, 0x04]);
  return jar;
}

const json = (v) => (fault === "api-garbage" ? new Response("<html><body>502 Bad Gateway</body></html>", { status: 200 }) : Response.json(v));
const notFound = () => new Response("not found", { status: 404 });
let requests = 0;
let downloads = 0;

function fileResponse(bytes, kind) {
  downloads++;
  const first = downloads === 1;
  const on = (name) => fault === `${kind}${name}-always` || (fault === `${kind}${name}-once` && first);
  if (kind === "" && fault === "html-jar") return new Response("<html><body>Service unavailable</body></html>", { status: 200 });
  if (kind === "" && fault === "empty-jar") return new Response(new Uint8Array(0), { status: 200 });
  const body = new ReadableStream({
    start(c) {
      if (on("corrupt")) { c.enqueue(new Uint8Array(Buffer.alloc(bytes.length, 8))); return c.close(); }
      c.enqueue(new Uint8Array(bytes.subarray(0, 100_000)));
      if (on("drop")) return c.error(new TypeError("terminated"));
      if (kind === "" && fault === "stall") return void setInterval(() => {}, 1000); // never closes; the timer stands in for the open socket
      c.enqueue(new Uint8Array(bytes.subarray(100_000)));
      c.close();
    },
  });
  return new Response(body, { status: 200, headers: { "content-length": String(bytes.length) } }); // as real hosts send
}

globalThis.fetch = async (input) => {
  const url = String(input);
  const u = new URL(url);
  const path = u.pathname;
  requests++;
  if (fault === "offline") throw new TypeError("fetch failed", { cause: Object.assign(new Error("getaddrinfo ENOTFOUND " + u.hostname), { code: "ENOTFOUND" }) });
  if (fault === "http500-always" || (fault === "http500-once" && requests === 1)) return new Response("oops", { status: 500 });
  if (down.includes(u.hostname)) return new Response("<html>503 Service Unavailable</html>", { status: 503 });
  if (garbage.includes(u.hostname)) return new Response("<html><body>Bad Gateway</body></html>", { status: 200 });
  const empty = fault === "api-empty";
  let m;

  if (u.hostname === "fill.papermc.io") {
    if (path === "/v3/projects/paper") return json(empty ? {} : { versions: { "26": [`${LATEST}-rc1`, LATEST], "1.21": ["1.21.11", "1.21.1"] } });
    if ((m = /^\/v3\/projects\/paper\/versions\/([^/]+)\/builds$/.exec(path))) {
      const v = decodeURIComponent(m[1]);
      if (!VERSIONS.includes(v)) return notFound();
      return json(empty ? [] : [{ channel: "STABLE", downloads: { "server:default": { url: `https://jars.invalid/paper/${v}`, checksums: { sha256: hash("sha256", jarFor("paper", v)) } } } }]);
    }
  }
  // Mojang serves the same files from two metadata hosts; the manifest's links name piston-meta either way.
  if (u.hostname === "piston-meta.mojang.com" || u.hostname === "launchermeta.mojang.com") {
    if (path === "/mc/game/version_manifest_v2.json") {
      return json(empty ? {} : { latest: { release: LATEST, snapshot: "26.4-snapshot-1" }, versions: VERSIONS.map((id) => ({ id, url: `https://piston-meta.mojang.com/v1/packages/${id}.json` })) });
    }
    if ((m = /^\/v1\/packages\/(.+)\.json$/.exec(path))) {
      const sha1 = hash("sha1", jarFor("vanilla", m[1]));
      return json(empty ? {} : { downloads: { server: { url: `https://piston-data.mojang.com/v1/objects/${sha1}/server.jar`, sha1 } } });
    }
  }
  // The jar by its sha1: piston-data today, launcher.mojang.com the older official URL for the same object.
  if ((u.hostname === "piston-data.mojang.com" || u.hostname === "launcher.mojang.com") && (m = /^\/v1\/objects\/([0-9a-f]{40})\/server\.jar$/.exec(path))) {
    const id = VERSIONS.find((v) => hash("sha1", jarFor("vanilla", v)) === m[1]);
    return id ? fileResponse(jarFor("vanilla", id), "") : notFound();
  }
  if (u.hostname === "meta.fabricmc.net") {
    if (path === "/v2/versions/game") return json(empty ? [] : [{ version: "26.4-snapshot-1", stable: false }, ...VERSIONS.toReversed().map((version) => ({ version, stable: true }))]);
    if (path === "/v2/versions/loader") return json(empty ? [] : [{ version: "0.19.0", stable: true }]);
    if (path === "/v2/versions/installer") return json(empty ? [] : [{ version: "1.2.0", stable: true }]);
    if ((m = /^\/v2\/versions\/loader\/([^/]+)\/[^/]+\/[^/]+\/server\/jar$/.exec(path))) {
      const v = decodeURIComponent(m[1]);
      if (!VERSIONS.includes(v)) return new Response("no such version", { status: 400 });
      return fileResponse(jarFor("fabric", v), "");
    }
  }
  if (u.hostname === "api.purpurmc.org") {
    if (path === "/v2/purpur") return json(empty ? {} : { versions: VERSIONS });
    if ((m = /^\/v2\/purpur\/([^/]+)\/latest$/.exec(path))) {
      const v = decodeURIComponent(m[1]);
      if (!VERSIONS.includes(v)) return notFound();
      return json(empty ? {} : { build: "2501", md5: hash("md5", jarFor("purpur", v)) });
    }
    if ((m = /^\/v2\/purpur\/([^/]+)\/2501\/download$/.exec(path))) return fileResponse(jarFor("purpur", decodeURIComponent(m[1])), "");
  }
  if (u.hostname === "maven.neoforged.net") {
    if (path === "/api/maven/versions/releases/net/neoforged/neoforge") return json(empty ? {} : { versions: NEOFORGE });
    if ((m = /^\/releases\/net\/neoforged\/neoforge\/([^/]+)\/neoforge-\1-installer\.jar(\.sha1)?$/.exec(path))) {
      if (!NEOFORGE.includes(m[1])) return notFound();
      const jar = jarFor("neoforge", m[1]);
      return m[2] ? new Response(fault === "api-garbage" ? "<html>oops</html>" : hash("sha1", jar)) : fileResponse(jar, "");
    }
  }
  if (u.hostname === "files.minecraftforge.net" && path === "/net/minecraftforge/forge/promotions_slim.json") return json(empty ? {} : { promos: FORGE });
  if (u.hostname === "maven.minecraftforge.net" && (m = /^\/net\/minecraftforge\/forge\/([^/]+)\/forge-\1-installer\.jar(\.sha1)?$/.exec(path))) {
    const jar = jarFor("forge", m[1]);
    return m[2] ? new Response(fault === "api-garbage" ? "<html>oops</html>" : hash("sha1", jar)) : fileResponse(jar, "");
  }
  if (u.hostname === "jars.invalid" && (m = /^\/(paper)\/(.+)$/.exec(path))) return fileResponse(jarFor(m[1], m[2]), "");

  if (u.hostname === "api.adoptium.net" && (m = /feature_releases\/(\d+)\//.exec(path))) {
    if (empty) return json([]);
    const tgz = readFileSync(process.env.MOCK_JAVA_TGZ);
    return json([{ release_name: `jdk-${m[1]}.0.1+9`, binaries: [{ package: { link: `https://java.invalid/jre-${m[1]}.tar.gz`, name: `OpenJDK${m[1]}U-jre_fake.tar.gz`, size: tgz.length, checksum: hash("sha256", fault === "java-bad-archive" ? Buffer.from("this is not an archive") : tgz) } }] }]);
  }
  // Adoptium's releases on GitHub (the second source for Java): the newest release, and every OS/arch's files —
  // jdk and jre, installers and signatures — so mc-local has to pick the right one by its name.
  if (u.hostname === "api.github.com" && (m = /^\/repos\/adoptium\/temurin(\d+)-binaries\/releases\/latest$/.exec(path))) {
    const n = m[1];
    const tag = `jdk-${n}.0.1+9`;
    const base = `https://github.com/adoptium/temurin${n}-binaries/releases/download/${encodeURIComponent(tag)}`;
    const assets = [];
    for (const kind of ["jdk", "jre"]) for (const [arch, os, ext] of [["aarch64", "linux", "tar.gz"], ["x64", "alpine-linux", "tar.gz"], ["x64", "linux", "tar.gz"],
      ["x64", "mac", "pkg"], ["x64", "mac", "tar.gz"], ["aarch64", "mac", "tar.gz"], ["x64", "windows", "msi"], ["x64", "windows", "zip"], ["x86-32", "windows", "zip"]]) {
      const name = `OpenJDK${n}U-${kind}_${arch}_${os}_hotspot_${n}.0.1_9.${ext}`;
      for (const extra of ["", ".sha256.txt", ".sig", ".json"]) assets.push({ name: name + extra, size: 1000, browser_download_url: `${base}/${name}${extra}` });
    }
    return json(empty ? { tag_name: tag, assets: [] } : { tag_name: tag, prerelease: false, assets });
  }
  if (u.hostname === "github.com" && (m = /^\/adoptium\/temurin\d+-binaries\/releases\/download\/[^/]+\/(OpenJDK\d+U-jre_[^/]+)$/.exec(path))) {
    const tgz = readFileSync(process.env.MOCK_JAVA_TGZ);
    const bytes = fault === "java-bad-archive" ? Buffer.from("this is not an archive") : tgz;
    if (m[1].endsWith(".sha256.txt")) return new Response(`${hash("sha256", bytes)}  ${m[1].slice(0, -".sha256.txt".length)}\n`);
    return fileResponse(bytes, "java-");
  }
  if (u.hostname === "maven.quiltmc.org") {
    if (path.endsWith("/quilt-installer/maven-metadata.xml")) {
      const xml = "<?xml version=\"1.0\"?>\n<metadata><groupId>org.quiltmc</groupId><artifactId>quilt-installer</artifactId>"
        + "<versioning><latest>0.15.1</latest><release>0.15.1</release><versions><version>0.15.1</version></versions></versioning></metadata>";
      return new Response(xml, { status: 200, headers: { "content-type": "application/xml" } });
    }
    // The installer jar and its checksum must describe the same bytes, as the real maven does.
    const installerBytes = Buffer.concat([Buffer.from([0x50, 0x4b, 0x03, 0x04]), Buffer.from("quilt-installer")]);
    if (/\/quilt-installer\/[^/]+\/quilt-installer-[^/]+\.jar\.sha1$/.test(path)) {
      return new Response(`${hash("sha1", installerBytes)}  quilt-installer.jar\n`);
    }
    if (/\/quilt-installer\/[^/]+\/quilt-installer-[^/]+\.jar$/.test(path)) {
      return fileResponse(installerBytes, "quilt-installer-");
    }
  }
  if (u.hostname === "meta.quiltmc.org") {
    if (path === "/v3/versions/loader") {
      return json(empty ? [] : [{ version: "0.31.0-beta.6" }, { version: "0.30.2" }, { version: "0.31.0-beta.5" }, { version: "0.29.0" }]);
    }
    if (path === "/v3/versions/game") return json([{ version: LATEST, stable: true }, { version: "1.21.11", stable: true }]);
  }
  if (u.hostname === "java.invalid") {
    return fileResponse(fault === "java-bad-archive" ? Buffer.from("this is not an archive") : readFileSync(process.env.MOCK_JAVA_TGZ), "java-");
  }
  throw new TypeError(`fetch failed (mock has no answer for ${url})`);
};
