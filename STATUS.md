# Project status and handoff

Written 2026-11-29. This file is the quick "where things stand" for anyone (or any assistant) picking the
project up. The deep reference is `PROMPT.md`; the user-facing guide is `README.md`; the work list is
`~/run-minecraft-server-cli-roadmap-prompts.md`.

## Where it is

- **Version 1.62.1** (`package.json`, and `USER_AGENT` in `mc-local.mjs` — a test keeps them in step).
- **One file, no dependencies:** `mc-local.mjs` (~4,900 lines) + `ch-cli.mjs` for the CraftHost API.
- **Repo:** `khaledq84ever/run-minecraft-server-cli` — **private**, default branch `main`.
- **Pushing:** a PM2 job (`~/bin/auto-push-khaled.sh`, every 30 min) commits anything uncommitted as
  `auto: snapshot …` and pushes. Nothing is lost if a session ends without committing, but the commit messages
  are machine-made.

## Tests — what is proven, and how

| Suite | Command | Last result |
|---|---|---|
| Offline unit | `npm test` | **320 tests, 307 pass, 0 fail, 13 skipped** on ubuntu-latest; **320 tests, 297 pass, 0 fail, 23 skipped** on windows-latest (run 51627319388, v1.59.0). Skips are Unix-only (process groups, SIGTERM, `/bin/sh` stand-ins) or Windows-only (`.bat` tests). macOS offline job has not yet been acquired by a runner. |
| Install stress | `npm run stress:install` (or `node tests/stress/install-stress.mjs 100`) | 146 scenarios × N; **14,600/14,600** at N=100 (43 min) |
| Menu, 100 ways | `npm run stress:menu100` | 10 different ways for each key 1–9 and 0, plus 12 for the letter keys: **112/112** (stand-in Java and hosts, Linux; also in CI) |
| Real menu walk | `node tests/stress/menu-stress.mjs real 2` | 8 paths × 2 = **16/16**, real Paper + real Java |
| Live network/boot | `RUN_NETWORK_TESTS=1 RUN_BOOT_TEST=1 RUN_JAVA_DOWNLOAD_TEST=1 node --test tests/network.test.mjs` | **22/22, 0 skipped** |

The offline suite uses a stand-in Java (`tests/helpers/mock-hosts.mjs`, `mock-modrinth.mjs`) for what real Java
cannot be made to do on demand: crashes, freezes, hangs, corrupt downloads. Everything else has been run against
real hosts, real Java and a real server.

## Verified against reality (not just mocks)

- Install + boot of all seven types: paper, vanilla, fabric, purpur, forge, neoforge, quilt.
- Quilt: real installer, `Done (4.109s)` on 26.3 with loader 0.30.2.
- Modrinth: real search and install; the downloaded file's sha512 matched Modrinth's own record.
- The project's own server jar (`server/server.jar`) is byte-identical to Mojang's official 26.3 server
  (sha1 `33680f5f2ac32864d6d7cf5e56a705fdb3e05f4c`).
- A real player ping and a real login handshake over the machine's public IP.
- `status` reads seed/spawn from a real 26.3 world (seed printed exactly, as 64-bit).

## NOT verified — say so plainly

- **Windows** (launchers, `.bat` tests, PowerShell paths) and **macOS**. Both are roadmap items 2 and 3.
- Hangar (roadmap 34 did Modrinth only).
- A full player join *into the world* — the login handshake reaches Login Success; 26.3 then asks for a cookie
  exchange a minimal client does not implement.

## Work done in the 2026-11-28/29 sessions (v1.21 → v1.45)

Roadmap Phase 3 and most of Phase 4: game settings `[G]`, worlds `[W]` (list/new/use/rename/delete/import),
status seed+spawn, gamerules, datapacks, server icon, ops levels, ban/pardon, Modrinth search/install/outdated/
compat, Quilt, custom jar (`install custom`), Fabric API offer, multi-server launcher roots, auto-start launchers,
`backup verify`, `--copy-to`, tiered retention, and the removal of the Arabic UI (English only now).

**Real bugs found and fixed** (each has a regression test that failed first):

1. `status` printed a **rounded** 64-bit seed (`…190000` for `…189879`) — a seed that never existed. Longs now
   stay BigInt to the screen.
2. `restore` accepted a backup whose world had **no level.dat** (a corrupted zip entry name is enough, since CRCs
   cover data and not names) and reported success, leaving an unplayable world.
3. `worlds import` of a folder **containing the server** copied its own staging folder into itself until the path
   broke (`ENAMETOOLONG`).
4. `--copy-to` pointing at the server's own folder claimed a **sha256-verified copy** of itself.
5. Raw `EISDIR` text leaked from `icon`, `backup verify` and `restore` when given a folder.
6. A server that outlived its console (killed mc-local window, Java still running) gave misleading advice; `status`
   now reports `Console: reachable|gone`.

## House rules that keep this project healthy

- **One file, zero dependencies.** Node 22+. No npm packages, ever.
- **Plain words.** Every error says what happened and what to do; never a raw Node error, never a stack.
- **Never invent a fact.** No guessed seed, no guessed rule, no guessed Java version, no made-up path in a message.
- **A test that fails first.** Bug fixes get a regression test proven red before the fix.
- **Prove the test has teeth** when it guards a hardening claim (see the v1.37.0 note about `readNbt`'s length check:
  removing it changed no test's result, and the code comment says so).
- **Never destroy user data.** Deletes move things aside (`deleted-*`, `world.before-restore-*`, `mods/removed/`).
- Bump `package.json` and `USER_AGENT` together; update `README.md` and `PROMPT.md` in the same change.

## Test-writing traps this codebase has already sprung (they cost real time)

1. A folder with **no `server.jar`** makes the menu ask "Set up the newest Minecraft server…" — answer it, or the
   test hangs.
2. Pressing `1` makes **that window the console**; the menu is no longer reading keys. Type `stop` there.
3. `[U]`'s prompt is `[Y/n]` — **Enter means yes** and will really update the server.
4. Menu screens can arrive in **more than one read**: wait for the row you assert on, not just the header.
5. `x` is a **valid** key now (`[X] Plugins`); use `z` for junk input.
6. An empty line leaves the `[P]`, `[M]`/`[X]`, `[G]` and `[W]` screens **without** a "Press Enter" pause.
7. `node --test` **buffers a failing test's output** — to see traces while debugging, run the flow as a plain
   script instead.

## Next sensible steps

- Windows and macOS truth passes (roadmap 2 and 3) — the largest remaining unknown.
- Bedrock/Geyser (37) needs a design note first: bore does not carry UDP.
- Cloud backup (48), incremental backups (45), restore-one-dimension (51).
