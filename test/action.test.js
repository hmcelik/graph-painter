// Runs the real Action as GitHub would, against a local repository and a stand-in for GitHub's API.
import assert from "node:assert/strict";
import { execFile, execFileSync } from "node:child_process";
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import http from "node:http";
import { tmpdir } from "node:os";
import path from "node:path";
import { after, before, test } from "node:test";
import { fileURLToPath } from "node:url";
import * as C from "../web/core.js";

const root = fileURLToPath(new URL("..", import.meta.url));
const dir = mkdtempSync(path.join(tmpdir(), "gp-action-"));
const remote = path.join(dir, "remote.git");
const git = (cwd, ...args) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", "-C", cwd, ...args], { encoding: "utf8" }).trim();
const range = C.makeRange(2024), crab = C.parseArt("..4..\n.444.\n44444");
let calls, real = {}, server;

before(async () => {
  const start = path.join(dir, "start");
  cpSync(path.join(root, "template"), start, { recursive: true });
  git(dir, "init", "-q", "-b", "main", start);
  git(start, "add", "-A");
  git(start, "commit", "-qm", "Initial commit");
  git(dir, "clone", "-q", "--bare", start, remote);
  server = http.createServer(async (req, res) => {
    let text = "";
    for await (const c of req) text += c;
    const body = JSON.parse(text);
    calls.push([req.method, req.url, body]);
    const contributionDays = Object.entries(real).map(([date, contributionCount]) => ({ date, contributionCount }));
    res.end(JSON.stringify(req.url === "/graphql" ? { data: { user: { contributionsCollection: { contributionCalendar: { weeks: [{ contributionDays }] } } } } } : {}));
  });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
});
after(() => { server.close(); rmSync(dir, { recursive: true, force: true }); });

let runs = 0;
async function run(body, { userId = 42, type = "User" } = {}) {
  calls = [];
  const work = path.join(dir, `work${runs++}`), event = path.join(dir, "event.json");
  git(dir, "clone", "-q", remote, work);
  writeFileSync(event, JSON.stringify({ issue: { number: 7, body, user: { id: userId } }, repository: { owner: { id: 42, login: "tester", type } } }));
  const url = `http://127.0.0.1:${server.address().port}`;
  const code = await new Promise((r) => execFile(process.execPath, [path.join(root, "action/index.js")], {
    env: { ...process.env, INPUT_TOKEN: "x", INPUT_DRAWING: "", GITHUB_API_URL: url, GITHUB_GRAPHQL_URL: `${url}/graphql`, GITHUB_EVENT_PATH: event, GITHUB_REPOSITORY: "tester/art", GITHUB_WORKSPACE: work, GITHUB_STEP_SUMMARY: "" },
  }, (e) => r(e ? e.code : 0)));
  const days = {};
  for (const l of git(remote, "log", "main", "--format=%ad %s", "--date=short").split("\n")) { const [d, s] = l.split(" "); if (s === "art") days[d] = (days[d] || 0) + 1; }
  return { code, days, reply: calls.find((c) => c[1].endsWith("/comments"))?.[2].body, closed: calls.some((c) => c[0] === "PATCH" && c[2].state === "closed") };
}
const saved = () => JSON.parse(git(remote, "show", "main:graph-painter.json")).days;
const job = (o) => C.encodeJob({ range, art: C.emptyArt(1), strength: "strong", ...o });
const place = (dx) => crab.map((r) => [...new Array(dx).fill(0), ...r]);

test("paints a drawing over real activity", async () => {
  real = { "2024-07-01": 10 };
  const r = await run(job({ art: place(5), scattered: { "2024-10-10": 3 } }));
  assert.equal(r.code, 0);
  assert.ok(r.closed);
  assert.match(r.reply, /added 183 commits/); // 9 pixels x 20 (twice the busiest real day) + 3
  assert.equal(r.days["2024-10-10"], 3);
  assert.deepEqual(saved(), r.days);
  assert.equal(git(remote, "log", "-1", "main", "--format=%an %ae"), "tester 42+tester@users.noreply.github.com");
  assert.match(git(remote, "ls-tree", "-r", "--name-only", "main"), /paint\.yml/);
});
test("sending the same drawing twice changes nothing", async () => {
  const head = git(remote, "rev-parse", "main");
  const r = await run(job({ art: place(5), scattered: { "2024-10-10": 3 } }));
  assert.match(r.reply, /already on your graph/);
  assert.equal(git(remote, "rev-parse", "main"), head);
});
test("adds, then erases, without touching the workflow's commit", async () => {
  const before = saved(), base = git(remote, "rev-list", "--max-parents=0", "main");
  const added = await run(job({ art: place(20) }));
  for (const [d, n] of Object.entries(before)) assert.equal(added.days[d], n);
  assert.ok(Object.keys(added.days).length > Object.keys(before).length);
  const gone = Object.keys(before);
  const r = await run(job({ erase: gone }));
  assert.equal(r.code, 0);
  assert.match(r.reply, /erased or redrew 10 earlier pixels/);
  assert.ok(gone.every((d) => !r.days[d]));
  assert.equal(Object.keys(r.days).length, 9);
  assert.equal(git(remote, "rev-list", "--max-parents=0", "main"), base);
  assert.equal(git(remote, "log", `${base}..main`, "--format=%H", "--", ".github"), "");
  git(remote, "fsck", "--strict");
});
test("erasing everything returns to the empty template, and it can paint again", async () => {
  const r = await run(job({ erase: Object.keys(saved()) }));
  assert.equal(r.code, 0);
  assert.deepEqual(r.days, {});
  assert.equal(git(remote, "rev-list", "--count", "main"), "1");
  assert.equal(Object.keys((await run(job({ art: place(5) }))).days).length, 9);
});
test("won't erase pixels underneath someone's own commit", async () => {
  const work = path.join(dir, "own");
  git(dir, "clone", "-q", remote, work);
  git(work, "commit", "-q", "--allow-empty", "-m", "My change");
  git(work, "push", "-q");
  const head = git(remote, "rev-parse", "main");
  const r = await run(job({ erase: Object.keys(saved()) }));
  assert.equal(r.code, 1);
  assert.match(r.reply, /can't be erased safely/);
  assert.equal(git(remote, "rev-parse", "main"), head);
});
test("ignores strangers, organizations and damaged codes", async () => {
  const head = git(remote, "rev-parse", "main");
  const stranger = await run(job({ art: place(30) }), { userId: 666 });
  assert.equal(calls.length, 0);
  assert.equal(stranger.reply, undefined);
  assert.match((await run(job({ art: place(30) }), { type: "Organization" })).reply, /personal account/);
  assert.match((await run("GP1-oops")).reply, /missing or damaged/);
  assert.equal(git(remote, "rev-parse", "main"), head);
});
test("the template listens only to its owner", () => {
  assert.match(readFileSync(path.join(root, "template/.github/workflows/paint.yml"), "utf8"), /issue\.user\.id == github\.event\.repository\.owner\.id/);
});
