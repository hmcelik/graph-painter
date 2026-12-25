import { execFile } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { checkDays, checkRepoName, fastImport, pushTips, readmeFor, README_STARTS } from "../web/core.js";

export class UserError extends Error {}

function run(cmd, args, { input } = {}) {
  return new Promise((resolve, reject) => {
    const child = execFile(cmd, args, {
      maxBuffer: 32 << 20,
      timeout: 180000,
      windowsHide: true,
      env: { ...process.env, GIT_TERMINAL_PROMPT: "0", GH_PROMPT_DISABLED: "1" },
    }, (err, stdout, stderr) => {
      if (err) { err.stderr = stderr; err.stdout = stdout; reject(err); } else resolve(stdout);
    });
    child.stdin.on("error", () => {}); // The exit code reports the real problem.
    child.stdin.end(input);
  });
}
const works = (cmd) => run(cmd, ["--version"]).then(() => true, () => false);

export async function status() {
  const [git, gh] = await Promise.all([works("git"), works("gh")]);
  let user = null;
  if (gh) {
    try {
      const u = JSON.parse(await run("gh", ["api", "user"]));
      user = { login: u.login, id: u.id, joined: Number(u.created_at?.slice(0, 4)) || null };
    } catch { /* Signed out or offline: the app explains what to do. */ }
  }
  return { git, gh, user };
}

export async function contributions(from, to) {
  if (![from, to].every((d) => /^\d{4}-\d\d-\d\d$/.test(d || ""))) throw new UserError("Invalid dates.");
  const query = `query($from:DateTime!,$to:DateTime!){viewer{contributionsCollection(from:$from,to:$to){contributionCalendar{weeks{contributionDays{date contributionCount}}}}}}`;
  let res;
  try {
    res = JSON.parse(await run("gh", ["api", "graphql", "-f", `query=${query}`, "-f", `from=${from}T00:00:00Z`, "-f", `to=${to}T23:59:59Z`]));
  } catch {
    throw new UserError("Couldn't read your contributions from GitHub.");
  }
  const days = {};
  for (const w of res.data.viewer.contributionsCollection.contributionCalendar.weeks)
    for (const d of w.contributionDays) if (d.contributionCount) days[d.date] = d.contributionCount;
  return { days };
}

const AUTH = ["-c", "credential.helper=", "-c", "credential.helper=!gh auth git-credential"];

/** The user's own repositories that contain nothing but a Graph Painter README. */
async function findArtRepos(only) {
  // Reading files from 100 repositories at once times out, so shortlist the ones with no code first.
  const list = `{viewer{repositories(first:100,ownerAffiliations:OWNER,isFork:false,orderBy:{field:PUSHED_AT,direction:DESC}){nodes{name isArchived primaryLanguage{name} defaultBranchRef{name}}}}}`;
  const ask = async (query) => JSON.parse(await run("gh", ["api", "graphql", "-f", `query=${query}`])).data.viewer;
  const names = (await ask(list)).repositories.nodes
    .filter((r) => !r.isArchived && !r.primaryLanguage && r.defaultBranchRef?.name === "main" && (!only || r.name === only))
    .slice(0, 25).map((r) => r.name);
  if (!names.length) return [];
  const details = await ask(`{viewer{${names.map((n, i) => `r${i}:repository(name:${JSON.stringify(n)}){name url isPrivate tree:object(expression:"HEAD:"){...on Tree{entries{name}}} readme:object(expression:"HEAD:README.md"){...on Blob{text}}}`).join(" ")}}}`);
  return Object.values(details).filter((r) => r?.tree?.entries?.length === 1 && README_STARTS.some((s) => r.readme?.text?.startsWith(s)));
}
/** Clone a candidate and count its commits per day, or return null if any commit isn't generated. */
async function readHistory(repo, dir) {
  await run("git", [...AUTH, "clone", "-q", "--bare", "--single-branch", "--branch", "main", `${repo.url}.git`, dir]);
  const log = await run("git", ["-C", dir, "log", "main", "--format=%ad %s", "--date=format:%Y-%m-%d"]);
  const days = {};
  for (const line of log.trim().split("\n")) {
    const [, date, subject] = line.match(/^(\S+) ?(.*)$/);
    if (subject === "empty") continue;
    if (!["art", "pixel"].includes(subject)) return null;
    days[date] = (days[date] || 0) + 1;
  }
  return days;
}
export async function artRepos() {
  try {
    const found = (await findArtRepos()).slice(0, 10);
    const repos = await Promise.all(found.map(async (r) => {
      const dir = await mkdtemp(path.join(tmpdir(), "graph-painter-"));
      try {
        const days = await readHistory(r, dir);
        return days && { name: r.name, private: r.isPrivate, days };
      } finally { await rm(dir, { recursive: true, force: true }); }
    }));
    return { repos: repos.filter(Boolean) };
  } catch (e) {
    console.error((e.stderr || e.message || "").trim());
    throw new UserError("Couldn't check GitHub for your earlier drawings.");
  }
}

/** One placeholder commit without art. Its address belongs to nobody, so it isn't a contribution. */
function blank(readme, branch = "main") {
  const who = `Graph Painter <graph-painter@localhost> ${Math.floor(Date.now() / 1000)} +0000`;
  return `commit refs/heads/${branch}\nauthor ${who}\ncommitter ${who}\ndata 6\nempty\nM 100644 inline README.md\ndata ${Buffer.byteLength(readme)}\n${readme}\n`;
}
const SPARE = "graph-painter-recount";
/**
 * GitHub keeps counting commits that a force push removed. It recounts a repository when its default
 * branch changes, so switch to a branch without art for up to a minute, and switch back. The recount
 * runs in the background and can finish a few minutes later.
 */
export async function recount({ login, name, url, dir, day, readme, wait = 3000, tries = 20 }) {
  const useBranch = (branch) => run("gh", ["api", "-X", "PATCH", `repos/${login}/${name}`, "-f", `default_branch=${branch}`]);
  const count = async () => (await contributions(day, day)).days[day] || 0;
  const pause = () => new Promise((r) => setTimeout(r, wait));
  const before = await count();
  await run("git", ["-C", dir, "fast-import", "--quiet", "--force"], { input: blank(readme, SPARE) });
  await run("git", ["-C", dir, ...AUTH, "push", "-q", "--force", `${url}.git`, `refs/heads/${SPARE}:refs/heads/${SPARE}`]);
  let dropped = false;
  try {
    await useBranch(SPARE);
    for (let i = 0; i < tries && !dropped; i++) {
      await pause();
      dropped = await count().then((n) => n < before, () => false);
    }
  } finally {
    // Leaving the spare branch as the default would hide the drawing, so try hard to switch back.
    for (let i = 0; ; i++) {
      try { await useBranch("main"); break; } catch {
        if (i === 4) throw new UserError(`The pixels were erased, but ${name} is still on the wrong branch, which hides its drawings. On GitHub, open the repository's Settings and change the default branch to main.`);
        await pause();
      }
    }
  }
  await run("git", ["-C", dir, ...AUTH, "push", "-q", `${url}.git`, `:refs/heads/${SPARE}`]).catch(() => {}); // Harmless if it stays.
}
/**
 * Change an existing Graph Painter repository. Adding pixels adds commits. Erasing rebuilds the
 * repository's history without them, and only if nobody pushed to it in the meantime.
 */
async function change(name, days, erase, user) {
  let repo;
  try { [repo] = await findArtRepos(name); } catch { throw new UserError("Couldn't reach GitHub. Nothing was changed."); }
  if (!repo) throw new UserError(`${name} isn't a repository that only holds Graph Painter art. Choose another.`);
  const dir = await mkdtemp(path.join(tmpdir(), "graph-painter-"));
  try {
    const old = path.join(dir, "old"), fresh = path.join(dir, "new");
    const history = await readHistory(repo, old);
    if (!history) throw new UserError(`${name} has commits that Graph Painter didn't make, so nothing was changed.`);
    if (erase.some((d) => !history[d])) throw new UserError(`${name} changed since you opened it. Reload the page and try again.`);
    const all = { ...history };
    for (const d of erase) delete all[d];
    for (const [d, n] of days) all[d] = (all[d] || 0) + n;
    const total = Object.entries(all).sort((a, b) => (a[0] < b[0] ? -1 : 1));
    const readme = readmeFor(total);
    if (erase.length) {
      const head = (await run("git", ["-C", old, "rev-parse", "main"])).trim();
      await run("git", ["init", "-q", "--bare", fresh]);
      await run("git", ["-C", fresh, "fast-import", "--quiet"], { input: total.length ? fastImport(total, user, readme) : blank(readme) });
      await run("git", ["-C", fresh, ...AUTH, "push", "-q", `--force-with-lease=refs/heads/main:${head}`, `${repo.url}.git`, "refs/heads/main:refs/heads/main"]);
      let recounted = false;
      try { await recount({ login: user.login, name, url: repo.url, dir: fresh, day: erase[0], readme }); recounted = true; }
      catch (e) { if (e instanceof UserError && e.message.startsWith("The pixels")) throw e; }
      return { url: repo.url, login: user.login, repo: name, recounted };
    } else {
      const head = (await run("git", ["-C", old, "rev-parse", "main"])).trim();
      await run("git", ["-C", old, "fast-import", "--quiet"], { input: fastImport(days, user, readme, "refs/heads/main^0") });
      const made = (await run("git", ["-C", old, "rev-list", "--reverse", "--first-parent", `${head}..main`])).trim().split("\n");
      for (const id of pushTips(made)) await run("git", ["-C", old, ...AUTH, "push", "-q", `${repo.url}.git`, `${id}:refs/heads/main`]);
    }
    return { url: repo.url, login: user.login, repo: name };
  } catch (e) {
    if (e instanceof UserError) throw e;
    throw new UserError(`Couldn't update ${name}. Nothing was changed. ${(e.stderr || "").trim().slice(0, 200)}`);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

/** Build the commits in a temporary folder, then push to a new repository or an earlier art one. */
export async function publish(body) {
  let days, repo;
  const erase = body.existing ? body.erase ?? [] : [];
  try {
    if (!Array.isArray(erase) || erase.length > 10000 || new Set(erase).size !== erase.length || !erase.every((d) => /^\d{4}-\d\d-\d\d$/.test(d))) throw new Error("Invalid days to erase.");
    days = erase.length && Array.isArray(body.days) && !body.days.length ? [] : checkDays(body.days);
    repo = checkRepoName(body.repo);
  } catch (e) {
    throw new UserError(e.message);
  }
  if (!body.existing && typeof body.private !== "boolean") throw new UserError("Choose public or private.");
  const { git, user } = await status();
  if (!git) throw new UserError("Install git, then try again.");
  if (!user) throw new UserError("Sign in with `gh auth login`, then try again.");
  if (body.login !== user.login) throw new UserError(`GitHub is now signed in as ${user.login}. Reload the page and check the account.`);

  if (body.existing) return change(repo, days, erase, user);

  // A new drawing never touches a repository that already exists.
  try {
    await run("gh", ["api", `repos/${user.login}/${repo}`]);
    throw new UserError(`You already have a repository called ${repo}. Choose another name.`);
  } catch (e) {
    if (e instanceof UserError) throw e;
    if (!/HTTP 404/.test(e.stderr || "")) throw new UserError("Couldn't reach GitHub. Nothing was created.");
  }

  const dir = await mkdtemp(path.join(tmpdir(), "graph-painter-"));
  try {
    const g = (...args) => run("git", ["-C", dir, ...args]);
    await g("init", "-q");
    await run("git", ["-C", dir, "fast-import", "--quiet"], { input: fastImport(days, user, readmeFor(days)) });

    let created;
    try {
      created = JSON.parse(await run("gh", ["api", "user/repos", "-X", "POST", "-f", `name=${repo}`,
        "-F", `private=${body.private}`, "-f", "description=Pixel art for my contribution graph"]));
    } catch (e) {
      throw new UserError(`GitHub didn't create the repository: ${(e.stderr || e.message).trim().slice(0, 200)}`);
    }
    try {
      await g(...AUTH, "push", "-q", created.clone_url, "refs/heads/main:refs/heads/main");
    } catch (e) {
      throw new UserError(`${repo} was created on GitHub, but the push failed. Delete that empty repository, then try again. ${(e.stderr || "").trim().slice(0, 200)}`);
    }
    return { url: created.html_url, login: user.login, repo };
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}
