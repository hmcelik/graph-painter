import { execFile } from "node:child_process";
import { checkDays, fastImport, planCommits, pushTips, readmeFor, SITE } from "../web/core.js";

/** A problem to explain to the person, as opposed to a bug. */
export class PaintError extends Error {}

/**
 * Apply a drawing to the checked-out repository in `cwd` and push it.
 * It only ever adds commits.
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
  if (job.erase.length) throw new PaintError("Erasing doesn't work from the site. To start over, delete this repository and create a new one.");
  const head = await git(["rev-parse", "HEAD"]);
  const log = (await git(["log", "--first-parent", "--format=%ad%x09%s", "--date=format:%Y-%m-%d"])).split("\n").map((l) => l.split("\t"));

  const kept = {};
  for (const [date, subject] of log) if (subject === "art") kept[date] = (kept[date] || 0) + 1;

  // Aim for the scattered counts instead of adding them again, so sending a drawing twice is harmless.
  const scattered = {};
  for (const [d, n] of Object.entries(job.scattered)) if (n > (kept[d] || 0)) scattered[d] = n - (kept[d] || 0);
  const plan = planCommits(job.art, job.range, existing, job.strength, kept, scattered);
  if (!plan.total) return 0;
  let days;
  try { days = checkDays(plan.days); } catch (e) { throw new PaintError(e.message); }

  const all = { ...kept };
  for (const [d, n] of days) all[d] = (all[d] || 0) + n;
  const total = Object.entries(all).sort((a, b) => (a[0] < b[0] ? -1 : 1));
  const readme = `${readmeFor(total)}\nPainted with [Graph Painter](${SITE}).\n`;
  const files = { "graph-painter.json": `${JSON.stringify({ days: Object.fromEntries(total) })}\n` };
  const user = { login: owner, id: ownerId };

  await git(["fast-import", "--quiet"], fastImport(days, user, readme, head, files));
  const made = (await git(["rev-list", "--reverse", "--first-parent", `${head}..refs/heads/main`])).split("\n");
  for (const id of pushTips(made)) await git(["push", "--quiet", "origin", `${id}:refs/heads/main`]);
  return plan.total;
}
