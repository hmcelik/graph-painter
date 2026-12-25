import { execFile } from "node:child_process";
import { checkDays, fastImport, planCommits, readmeFor, SITE } from "../web/core.js";

/** A problem to explain to the person, as opposed to a bug. */
export class PaintError extends Error {}

/**
 * Apply a drawing to the checked-out repository in `cwd` and push it.
 * Only commits called "art" are ever counted, replaced or removed.
 */
export async function paint({ cwd, owner, ownerId, job, existing }) {
  const git = (args, input) => new Promise((resolve, reject) => {
    const child = execFile("git", args, { cwd, maxBuffer: 64 << 20 }, (err, out, stderr) => {
      if (err) { err.stderr = stderr; reject(err); } else resolve(out.trim());
    });
    child.stdin.on("error", () => {}); // The exit code reports the real problem.
    child.stdin.end(input);
  });
  if (await git(["rev-parse", "--abbrev-ref", "HEAD"]) !== "main") throw new PaintError("Rename this repository's default branch to `main`, then send the drawing again.");
  const head = await git(["rev-parse", "HEAD"]);
  const log = (await git(["log", "--first-parent", "--format=%H%x09%ad%x09%s", "--date=format:%Y-%m-%d"])).split("\n").map((l) => l.split("\t"));

  // `base` is the newest commit that isn't art. Commits above it can be rebuilt; older ones stay.
  const history = {}, fixed = {};
  let base = null;
  for (const [hash, date, subject] of log) {
    if (subject !== "art") { base ||= hash; continue; }
    history[date] = (history[date] || 0) + 1;
    if (base) fixed[date] = (fixed[date] || 0) + 1;
  }
  if (!base) throw new PaintError("This repository wasn't made from the Graph Painter template. Create a new one from the site.");

  const erase = job.erase.filter((d) => history[d]);
  if (erase.some((d) => fixed[d])) throw new PaintError("Some of those pixels are older than another change in this repository, so they can't be erased safely. Delete the repository and create a new one to start over.");

  const left = { ...existing }, kept = { ...history };
  for (const d of erase) { left[d] = Math.max(0, (left[d] || 0) - history[d]); delete kept[d]; }
  // Aim for the scattered counts instead of adding them again, so sending a drawing twice is harmless.
  const scattered = {};
  for (const [d, n] of Object.entries(job.scattered)) if (n > (kept[d] || 0)) scattered[d] = n - (kept[d] || 0);
  const plan = planCommits(job.art, job.range, left, job.strength, kept, scattered);
  if (!plan.total && !erase.length) return { added: 0, erased: 0 };
  let days = [];
  try { if (plan.total) days = checkDays(plan.days); } catch (e) { throw new PaintError(e.message); }

  const all = { ...kept };
  for (const [d, n] of days) all[d] = (all[d] || 0) + n;
  const total = Object.entries(all).sort((a, b) => (a[0] < b[0] ? -1 : 1));
  const readme = `${readmeFor(total)}\nPainted with [Graph Painter](${SITE}).\n`;
  const files = { "graph-painter.json": `${JSON.stringify({ days: Object.fromEntries(total) })}\n` };
  const user = { login: owner, id: ownerId };

  if (!erase.length) {
    await git(["fast-import", "--quiet"], fastImport(days, user, readme, head, files));
  } else {
    // Rebuild on top of `base`, so the workflow file is never part of a rewritten commit.
    const redo = total.map(([d, n]) => [d, n - (fixed[d] || 0)]).filter((d) => d[1] > 0);
    if (redo.length) await git(["fast-import", "--quiet", "--force"], fastImport(redo, user, readme, base, files));
    else await git(["update-ref", "refs/heads/main", base]);
  }
  await git(["push", "--quiet", ...(erase.length ? [`--force-with-lease=refs/heads/main:${head}`] : []), "origin", "refs/heads/main:refs/heads/main"]);
  return { added: plan.total, erased: erase.length };
}
