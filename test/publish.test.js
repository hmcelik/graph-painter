// Runs the real git code against a fake `gh` and a local bare repository. Nothing leaves this computer.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import http from "node:http";
import { tmpdir } from "node:os";
import path from "node:path";
import { after, before, test } from "node:test";
import * as C from "../web/core.js";
import { artRepos, publish, recount } from "../src/github.js";
import { createServer } from "../src/server.js";

const skip = process.platform === "win32" && "uses a shell script as the fake gh";
const dir = mkdtempSync(path.join(tmpdir(), "gp-test-"));
const oldPath = process.env.PATH;
const git = (repo, ...args) => execFileSync("git", ["-C", repo, ...args], { encoding: "utf8" }).trim();
const body = { login: "tester", repo: "new-art", private: false, days: [["2025-03-02", 3], ["2025-03-01", 2]] };

before(() => {
  writeFileSync(path.join(dir, "gh"), `#!/bin/sh
echo "$*" >> '${dir}/calls'
case "$*" in
  --version) echo gh ;;
  "api user --jq .login") echo tester ;;
  "api user") echo '{"login":"tester","id":42}' ;;
  "api -X PATCH repos/tester/new-art -f default_branch="*) [ -e '${dir}/stuck' ] && [ "\${6}" = default_branch=main ] && exit 1; echo "\${6#*=}" > '${dir}/default' ;;
  *contributionsCollection*) n=5; grep -q recount '${dir}/default' 2>/dev/null && n=0
    echo "{\\"data\\":{\\"viewer\\":{\\"contributionsCollection\\":{\\"contributionCalendar\\":{\\"weeks\\":[{\\"contributionDays\\":[{\\"date\\":\\"2025-03-02\\",\\"contributionCount\\":$n},{\\"date\\":\\"2025-04-01\\",\\"contributionCount\\":$n},{\\"date\\":\\"2025-03-01\\",\\"contributionCount\\":$n}]}]}}}}}" ;;
  "api repos/tester/taken") echo '{}' ;;
  "api repos/tester/"*) echo 'gh: Not Found (HTTP 404)' >&2; exit 1 ;;
  "api user/repos "*) git init -q --bare '${dir}/remote.git'; echo '{"clone_url":"${dir}/remote.git","html_url":"https://example.test/new-art"}' ;;
  *"repositories("*) cat '${dir}/repos.json' ;;
  *"repository("*) cat '${dir}/details.json' ;;
  *) echo "unexpected: $*" >&2; exit 1 ;;
esac
`);
  chmodSync(path.join(dir, "gh"), 0o755);
  process.env.PATH = `${dir}${path.delimiter}${oldPath}`;
});
after(() => { process.env.PATH = oldPath; rmSync(dir, { recursive: true, force: true }); });

test("refuses a repository that already exists", { skip }, async () => {
  await assert.rejects(publish({ ...body, repo: "taken" }), /already have a repository/);
  assert.ok(!readFileSync(path.join(dir, "calls"), "utf8").includes("user/repos"));
});
test("refuses when the signed-in account changed", { skip }, async () => {
  await assert.rejects(publish({ ...body, login: "someone" }), /now signed in as tester/);
});
test("publishes the exact commits and dates", { skip }, async () => {
  const done = await publish(body);
  assert.equal(done.url, "https://example.test/new-art");
  const remote = path.join(dir, "remote.git");
  assert.equal(git(remote, "log", "main", "--format=%ad %ae", "--date=short"),
    [...Array(3).fill("2025-03-02"), ...Array(2).fill("2025-03-01")].map((d) => `${d} 42+tester@users.noreply.github.com`).join("\n"));
  assert.match(git(remote, "show", "main:README.md"), /## 2025\n\n```text\n\.4\n/);
  git(remote, "fsck", "--strict");
});
function listRepos(change = {}) {
  const readme = git(path.join(dir, "remote.git"), "show", "main:README.md");
  writeFileSync(path.join(dir, "repos.json"), JSON.stringify({ data: { viewer: { repositories: { nodes: [
    { name: "new-art", isArchived: false, primaryLanguage: null, defaultBranchRef: { name: "main" } }, { name: "code", primaryLanguage: { name: "C" } }] } } } }));
  writeFileSync(path.join(dir, "details.json"), JSON.stringify({ data: { viewer: { r0: {
    name: "new-art", url: path.join(dir, "remote"), isPrivate: false,
    tree: { entries: [{ name: "README.md" }] }, readme: { text: readme }, ...change,
  } } } }));
}
test("finds and adds to an earlier art repository", { skip }, async () => {
  const remote = path.join(dir, "remote.git");
  git(remote, "branch", "first", "main");
  listRepos();
  assert.deepEqual((await artRepos()).repos, [{ name: "new-art", private: false, days: { "2025-03-02": 3, "2025-03-01": 2 } }]);
  await publish({ ...body, existing: true, days: [["2024-05-05", 4]] });
  assert.equal(git(remote, "rev-list", "--count", "main"), "9");
  git(remote, "merge-base", "--is-ancestor", "first", "main");
  assert.match(git(remote, "show", "main:README.md"), /## 2024[^]*## 2025/);
  git(remote, "fsck", "--strict");
});
test("adds big drawings in batches GitHub will count", { skip }, async () => {
  const remote = path.join(dir, "remote.git");
  git(remote, "config", "core.logAllRefUpdates", "always");
  const head = git(remote, "rev-parse", "main");
  listRepos();
  await publish({ ...body, existing: true, days: [["2023-05-05", 1000], ["2023-05-06", 1000]] });
  const tips = [head, ...git(remote, "reflog", "main", "--format=%H").split("\n").reverse()];
  assert.deepEqual(tips.slice(1).map((t, i) => git(remote, "rev-list", "--count", `${tips[i]}..${t}`)), ["900", "900", "200"]);
  git(remote, "update-ref", "refs/heads/main", head);
});
test("erases days and leaves the rest", { skip }, async () => {
  const remote = path.join(dir, "remote.git");
  const count = (d) => git(remote, "log", "main", "--format=%ad", "--date=short").split("\n").filter((x) => x === d).length;
  listRepos();
  const done = await publish({ ...body, existing: true, days: [["2025-03-02", 1], ["2025-04-01", 2]], erase: ["2025-03-02"] });
  assert.equal(done.recounted, true);
  assert.match(readFileSync(path.join(dir, "calls"), "utf8"), /default_branch=graph-painter-recount\n[^]*default_branch=main\n/);
  assert.equal(readFileSync(path.join(dir, "default"), "utf8").trim(), "main");
  assert.ok(!git(remote, "branch", "--list").includes("recount"));
  assert.deepEqual(["2025-03-01", "2025-03-02", "2025-04-01", "2024-05-05"].map(count), [2, 1, 2, 4]);
  await publish({ ...body, existing: true, days: [], erase: ["2025-04-01"] });
  assert.equal(git(remote, "rev-list", "--count", "main"), "7");
  git(remote, "fsck", "--strict");
  const head = git(remote, "rev-parse", "main");
  await assert.rejects(publish({ ...body, existing: true, days: [], erase: ["2020-01-01"] }), /changed since/);
  await assert.rejects(publish({ ...body, existing: true, days: [], erase: ["--x"] }), /Invalid days/);
  assert.equal(git(remote, "rev-parse", "main"), head);
});
test("says what to do if the default branch can't be switched back", { skip }, async () => {
  writeFileSync(path.join(dir, "stuck"), "");
  const work = path.join(dir, "remote.git");
  await assert.rejects(recount({ login: "tester", name: "new-art", url: path.join(dir, "remote"), dir: work, day: "2025-03-01", readme: "x", wait: 1 }), /change the default branch to main/);
  rmSync(path.join(dir, "stuck"));
  rmSync(path.join(dir, "default"));
  git(work, "branch", "-D", "graph-painter-recount");
});
test("can erase everything and then draw again", { skip }, async () => {
  const remote = path.join(dir, "remote.git");
  listRepos();
  await publish({ ...body, existing: true, days: [], erase: ["2025-03-01", "2025-03-02", "2024-05-05"] });
  assert.equal(git(remote, "log", "main", "--format=%s %ae"), "empty graph-painter@localhost");
  listRepos();
  assert.deepEqual((await artRepos()).repos[0].days, {});
  await publish({ ...body, existing: true });
  listRepos();
  assert.deepEqual((await artRepos()).repos[0].days, { "2025-03-01": 2, "2025-03-02": 3 });
  git(remote, "fsck", "--strict");
});
test("refuses to add to repositories with anything else in them", { skip }, async () => {
  const remote = path.join(dir, "remote.git");
  const add = () => publish({ ...body, existing: true });
  listRepos({ tree: { entries: [{ name: "README.md" }, { name: "src" }] } });
  await assert.rejects(add, /only holds Graph Painter art/);
  listRepos({ readme: { text: "# My project" } });
  await assert.rejects(add, /only holds Graph Painter art/);
  listRepos();
  const head = git(remote, "rev-parse", "main");
  const mine = git(remote, "-c", "user.name=t", "-c", "user.email=t@t", "commit-tree", "main^{tree}", "-p", "main", "-m", "Real work");
  git(remote, "update-ref", "refs/heads/main", mine);
  await assert.rejects(add, /didn't make/);
  assert.equal(git(remote, "rev-parse", "main"), mine);
  assert.notEqual(head, mine);
});
test("the downloaded script makes the same commits", { skip }, () => {
  const readme = C.readmeFor(C.checkDays(body.days));
  const script = path.join(dir, "art.sh");
  writeFileSync(script, C.shellScript(C.checkDays(body.days), { login: "tester", id: 42 }, "from-script", false, readme));
  const out = execFileSync("sh", [script], { cwd: dir, input: "n\n", encoding: "utf8" });
  assert.match(out, /Made 5 commits/);
  const repo = path.join(dir, "from-script");
  assert.equal(git(repo, "rev-parse", "main"), git(path.join(dir, "remote.git"), "rev-parse", "first"));
  assert.equal(git(repo, "status", "--porcelain"), "");
  assert.ok(existsSync(path.join(repo, "README.md")));
  assert.throws(() => execFileSync("sh", [script], { cwd: dir, input: "n\n", stdio: "pipe" }));
});

test("the server rejects other sites and unknown files", async () => {
  const server = createServer({ status: async () => ({ ok: true }) });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  const { port } = server.address();
  const get = (p, headers = {}) => new Promise((resolve, reject) => http.get({ host: "127.0.0.1", port, path: p, headers }, (res) => {
    let text = ""; res.on("data", (d) => { text += d; }); res.on("end", () => resolve({ code: res.statusCode, text }));
  }).on("error", reject));
  try {
    const page = await get("/");
    const token = page.text.match(/local-token" content="(\w{48})"/)[1];
    assert.equal((await get("/api/status")).code, 403);
    assert.equal((await get("/api/status", { "X-Token": token })).code, 200);
    assert.equal((await get("/", { Host: "evil.test" })).code, 403);
    for (const p of ["/../package.json", "/%2e%2e/package.json", "/constructor", "/package.json"]) assert.equal((await get(p)).code, 404, p);
  } finally { server.close(); }
});
