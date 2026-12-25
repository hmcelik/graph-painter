import { appendFile, readFile } from "node:fs/promises";
import { decodeJob, toISO } from "../web/core.js";
import { paint, PaintError } from "./paint.js";

const { env } = process;
const token = env.INPUT_TOKEN;
const api = env.GITHUB_API_URL || "https://api.github.com";

async function request(method, url, body) {
  const res = await fetch(url, {
    method,
    headers: { Authorization: `Bearer ${token}`, Accept: "application/vnd.github+json", "User-Agent": "graph-painter", "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  if (!res.ok) throw new Error(`GitHub answered ${res.status} to ${method} ${new URL(url).pathname}`);
  return res.json();
}
async function contributions(login, range) {
  const query = "query($login:String!,$from:DateTime!,$to:DateTime!){user(login:$login){contributionsCollection(from:$from,to:$to){contributionCalendar{weeks{contributionDays{date contributionCount}}}}}}";
  const res = await request("POST", env.GITHUB_GRAPHQL_URL || `${api}/graphql`, {
    query, variables: { login, from: `${toISO(range.first)}T00:00:00Z`, to: `${toISO(range.end)}T23:59:59Z` },
  });
  if (!res.data?.user) throw new Error(`Couldn't read contributions: ${JSON.stringify(res.errors)}`);
  const days = {};
  for (const w of res.data.user.contributionsCollection.contributionCalendar.weeks)
    for (const d of w.contributionDays) if (d.contributionCount) days[d.date] = d.contributionCount;
  return days;
}

const event = JSON.parse(await readFile(env.GITHUB_EVENT_PATH, "utf8"));
const { issue } = event, owner = event.repository.owner;
async function say(text) {
  console.log(text);
  if (env.GITHUB_STEP_SUMMARY) await appendFile(env.GITHUB_STEP_SUMMARY, `${text}\n`);
  if (issue) await request("POST", `${api}/repos/${env.GITHUB_REPOSITORY}/issues/${issue.number}/comments`, { body: text });
}

// The workflow checks this too. Anyone can open an issue on a public repository.
if (issue && issue.user.id !== owner.id) {
  console.log("Ignored: only the repository's owner can paint.");
} else {
  try {
    if (owner.type !== "User") throw new PaintError("This only works in a repository on your personal account, not in an organization.");
    let job;
    try { job = decodeJob(issue ? issue.body : env.INPUT_DRAWING); } catch (e) { throw new PaintError(e.message); }
    const existing = await contributions(owner.login, job.range);
    const { added, erased } = await paint({ cwd: env.GITHUB_WORKSPACE, owner: owner.login, ownerId: owner.id, job, existing });
    const year = job.range.year, profile = `https://github.com/${owner.login}${year ? `?tab=overview&from=${year}-01-01&to=${year}-12-31` : ""}`;
    const count = (n, word) => `${n.toLocaleString("en")} ${word}${n === 1 ? "" : "s"}`;
    const done = [added && `added ${count(added, "commit")}`, erased && `erased or redrew ${count(erased, "earlier pixel")}`].filter(Boolean).join(" and ");
    await say(done ? `Painted: ${done}. [See it on your profile](${profile}). Your graph can take a few minutes to update.` : "This drawing is already on your graph, so nothing changed.");
    if (issue) await request("PATCH", `${api}/repos/${env.GITHUB_REPOSITORY}/issues/${issue.number}`, { state: "closed" });
  } catch (e) {
    if (!(e instanceof PaintError)) console.error(e, e.stderr || "");
    await say(e instanceof PaintError ? e.message : "Painting failed and your graph wasn't changed. The Actions tab has the details.").catch(console.error);
    process.exitCode = 1;
  }
}
