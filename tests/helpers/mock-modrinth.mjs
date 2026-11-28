// Preload (node --import) that replaces fetch with a stand-in for api.modrinth.com and cdn.modrinth.com, so
// `mc-local modrinth` can be tested offline. MOCK_MODRINTH_FAULT makes it misbehave the way the real thing can:
//   corrupt      the file arrives complete but with the wrong bytes (its sha512 does not match)
//   offline      every request fails like a missing connection
//   api-garbage  the API answers 200 with an HTML page instead of JSON (a proxy or a broken front-end)
//   http500      every request answers HTTP 500
//   notfound     every project is unknown (404)
// The projects here are made up on purpose: no real mod is named in a test.
import { createHash } from "node:crypto";

const fault = process.env.MOCK_MODRINTH_FAULT || "";
const MC = "26.3";

const jar = (name) => {
  const bytes = Buffer.alloc(4096, `${name};`);
  bytes.set([0x50, 0x4b, 0x03, 0x04]); // a real zip signature: mc-local checks that a jar really is one
  return bytes;
};
const sha512 = (bytes) => createHash("sha512").update(bytes).digest("hex");

/** project_id → project. `versions` is newest first, as Modrinth returns them. */
const PROJECTS = {
  p_testmod: {
    slug: "testmod", title: "Test Mod", project_type: "mod",
    server_side: "optional", client_side: "optional",
    versions: [
      { id: "v_testmod_2", filename: "testmod-2.0.jar", loaders: ["fabric"], deps: [{ project_id: "p_testlib", dependency_type: "required" }] },
      { id: "v_testmod_1", filename: "testmod-1.0.jar", loaders: ["fabric"], deps: [{ project_id: "p_testlib", dependency_type: "required" }] },
    ],
  },
  p_testlib: {
    slug: "testlib", title: "Test Library", project_type: "mod",
    server_side: "required", client_side: "optional",
    versions: [{ id: "v_testlib_1", filename: "testlib-1.0.jar", loaders: ["fabric"], deps: [] }],
  },
  p_clientonly: {
    slug: "clientonly", title: "Client Only Mod", project_type: "mod",
    server_side: "unsupported", client_side: "required",
    versions: [{ id: "v_client_1", filename: "clientonly-1.0.jar", loaders: ["fabric"], deps: [] }],
  },
  p_optdep: {
    slug: "optdep", title: "Optional Dep Mod", project_type: "mod",
    server_side: "optional", client_side: "optional",
    versions: [{ id: "v_opt_1", filename: "optdep-1.0.jar", loaders: ["fabric"], deps: [{ project_id: "p_testlib", dependency_type: "optional" }] }],
  },
  p_fabricapi: {
    slug: "fabric-api", title: "Fabric API", project_type: "mod",
    server_side: "required", client_side: "required",
    versions: [{ id: "v_fapi_1", filename: "fabric-api-1.0.jar", loaders: ["fabric"], deps: [] }],
  },
  p_stuckmod: {
    slug: "stuckmod", title: "Stuck Mod", project_type: "mod",
    server_side: "required", client_side: "optional",
    versions: [{ id: "v_stuck_1", filename: "stuckmod-1.0.jar", loaders: ["fabric"], deps: [], gv: ["1.21.1"] }],
  },
  p_paperplugin: {
    slug: "paperplugin", title: "Paper Plugin", project_type: "plugin",
    server_side: "required", client_side: "unsupported",
    versions: [{ id: "v_pp_1", filename: "paperplugin-1.0.jar", loaders: ["paper"], deps: [] }],
  },
};

const bySlug = (slug) => Object.entries(PROJECTS).find(([, p]) => p.slug === slug)?.[0];
const idOf = (slugOrId) => (PROJECTS[slugOrId] ? slugOrId : bySlug(slugOrId));

const projectJson = (id) => {
  const p = PROJECTS[id];
  return { id, slug: p.slug, title: p.title, project_type: p.project_type, server_side: p.server_side, client_side: p.client_side, versions: [MC] };
};
const versionJson = (id, v) => ({
  id: v.id, project_id: id, name: v.filename, version_number: v.filename.replace(/\.jar$/, ""),
  version_type: "release", game_versions: v.gv ?? [MC], loaders: v.loaders,
  dependencies: v.deps, files: [{
    primary: true, filename: v.filename, size: 4096,
    url: `https://cdn.modrinth.com/data/${id}/versions/${v.id}/${v.filename}`,
    hashes: { sha512: sha512(jar(v.filename)) },
  }],
});

const json = (v) => (fault === "api-garbage"
  ? new Response("<html><body>502 Bad Gateway</body></html>", { status: 200, headers: { "content-type": "text/html" } })
  : Response.json(v));

let fileRequests = 0;

const realFetch = globalThis.fetch;
globalThis.fetch = async (input, init) => {
  const url = typeof input === "string" ? input : input.url;
  let u;
  try { u = new URL(url); } catch { return realFetch(input, init); }
  if (u.hostname !== "api.modrinth.com" && u.hostname !== "cdn.modrinth.com") return realFetch(input, init);

  if (fault === "offline") throw Object.assign(new TypeError("fetch failed"), { cause: Object.assign(new Error("getaddrinfo ENOTFOUND"), { code: "ENOTFOUND" }) });
  if (fault === "http500") return new Response("server error", { status: 500 });
  if (u.hostname === "cdn.modrinth.com") {
    fileRequests++;
    const name = decodeURIComponent(u.pathname.split("/").pop());
    return new Response(fault === "corrupt" ? Buffer.alloc(4096, "wrong bytes") : jar(name), { status: 200 });
  }

  const path = u.pathname;
  if (path === "/v2/version_files" || path === "/v2/version_files/update") {
    let body = {};
    try { body = JSON.parse(init?.body ?? "{}"); } catch { return new Response("bad request", { status: 400 }); }
    const hashes = Array.isArray(body.hashes) ? body.hashes : [];
    const wantLoaders = body.loaders ?? null;
    const wantVersions = body.game_versions ?? null;
    const out = {};
    for (const hash of hashes) {
      // Which project+version is this file? (a hash nobody knows is simply absent, as Modrinth does)
      let hit = null;
      for (const [id, p] of Object.entries(PROJECTS)) {
        for (const v of p.versions) if (sha512(jar(v.filename)) === hash) hit = { id, v };
      }
      if (!hit) continue;
      if (path === "/v2/version_files") { out[hash] = versionJson(hit.id, hit.v); continue; }
      // .../update: the newest version of that project matching the asked-for loader and Minecraft
      const newest = PROJECTS[hit.id].versions
        .filter((v) => !wantLoaders || v.loaders.some((l) => wantLoaders.includes(l)))
        .find(() => !wantVersions || wantVersions.includes(MC));
      if (newest) out[hash] = versionJson(hit.id, newest);
    }
    return json(out);
  }
  if (path === "/v2/search") {
    const q = (u.searchParams.get("query") || "").toLowerCase();
    const hits = Object.entries(PROJECTS)
      .filter(([, p]) => fault !== "notfound" && (p.slug.includes(q) || p.title.toLowerCase().includes(q)))
      .map(([id, p]) => ({
        project_id: id, slug: p.slug, title: p.title, description: `${p.title} description`,
        project_type: p.project_type, categories: [...new Set(p.versions.flatMap((v) => v.loaders))],
        versions: [MC], downloads: 1000,
      }));
    return json({ hits, total_hits: hits.length, offset: 0, limit: 20 });
  }
  if (path === "/v2/projects") {
    const ids = JSON.parse(u.searchParams.get("ids") || "[]");
    return json(ids.filter((id) => PROJECTS[id] && fault !== "notfound").map(projectJson));
  }
  const m = /^\/v2\/project\/([^/]+)(\/version)?$/.exec(path);
  if (m) {
    const id = idOf(decodeURIComponent(m[1]));
    if (!id || fault === "notfound") return new Response("not found", { status: 404 });
    if (!m[2]) return json(projectJson(id));
    const wantLoaders = JSON.parse(u.searchParams.get("loaders") || "null");
    const wantVersions = JSON.parse(u.searchParams.get("game_versions") || "null");
    const list = PROJECTS[id].versions
      .filter((v) => !wantLoaders || v.loaders.some((l) => wantLoaders.includes(l)))
      .filter((v) => !wantVersions || (v.gv ?? [MC]).some((g) => wantVersions.includes(g)))
      .map((v) => versionJson(id, v));
    return json(list);
  }
  return new Response("not found", { status: 404 });
};

export const mock = { jar, sha512, PROJECTS, fileRequests: () => fileRequests, MC };
