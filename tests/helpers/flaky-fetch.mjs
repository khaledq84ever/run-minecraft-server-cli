// Preload (node --import) that replaces fetch for offline download tests: a fake Paper API plus a jar
// download that misbehaves the way real connections do. FLAKY_MODE:
//   drop-once    — the first download breaks off after 100 KB ("terminated", like undici), then works
//   drop-always  — every download breaks off
//   corrupt-once — the first download arrives complete but with the wrong bytes
import { createHash } from "node:crypto";

export const JAR = Buffer.alloc(300_000, 7);
JAR.set([0x50, 0x4b, 0x03, 0x04]); // a jar is a zip: mc-local refuses a download that does not start like one
const sha256 = createHash("sha256").update(JAR).digest("hex");
const mode = process.env.FLAKY_MODE || "drop-once";
let downloads = 0;

globalThis.fetch = async (input) => {
  const url = String(input);
  if (url.includes("fill.papermc.io") && url.endsWith("/builds")) {
    return Response.json([{ channel: "STABLE", downloads: { "server:default": { url: "https://flaky.invalid/paper.jar", checksums: { sha256 } } } }]);
  }
  if (url === "https://flaky.invalid/paper.jar") {
    downloads++;
    const drop = mode === "drop-always" || (mode === "drop-once" && downloads === 1);
    const corrupt = mode === "corrupt-once" && downloads === 1;
    const body = new ReadableStream({
      start(c) {
        if (corrupt) { c.enqueue(new Uint8Array(Buffer.alloc(JAR.length, 8))); return c.close(); }
        c.enqueue(new Uint8Array(JAR.subarray(0, 100_000)));
        if (drop) return c.error(new TypeError("terminated"));
        c.enqueue(new Uint8Array(JAR.subarray(100_000)));
        c.close();
      },
    });
    return new Response(body, { status: 200 });
  }
  throw new TypeError(`fetch failed (offline test: ${url})`);
};
