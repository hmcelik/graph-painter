// Pure logic shared by the browser app, the local server and the tests.
export const ROWS = 7;
export const MAX_COMMITS = 20000;
// Where the hosted page sends people. Change these in a fork.
export const SITE = "https://hmcelik.github.io/graph-painter/";
export const TEMPLATE = { owner: "hmcelik", name: "graph-painter-template" };
export const FIRST_YEAR = 2008;
export const STRENGTHS = { light: 1, strong: 2, bold: 4 };

const DAY = 86400000;
export const toISO = (ms) => new Date(ms).toISOString().slice(0, 10);
export const fromISO = (s) => Date.parse(`${s}T00:00:00Z`);

/** Calendar for one year, or the last 12 months when year is null. All dates are UTC. */
export function makeRange(year, now = Date.now()) {
  const today = fromISO(toISO(now));
  const first = year ? Date.UTC(year, 0, 1) : today - 364 * DAY;
  const end = year ? Date.UTC(year, 11, 31) : today;
  // Today at noon UTC may still be in the future, so yesterday is the last paintable day.
  const last = Math.min(end, today - DAY);
  const start = first - new Date(first).getUTCDay() * DAY;
  const weeks = Math.floor((end - start) / (7 * DAY)) + 1;
  return { year: year || null, first, end, last, start, weeks };
}
export const dateAt = (range, x, y) => range.start + (x * 7 + y) * DAY;
export function isOpen(range, x, y) {
  const d = dateAt(range, x, y);
  return x >= 0 && x < range.weeks && d >= range.first && d <= range.last;
}

/* Art is an array of 7 rows, each an array of shades 0-4. */
export const emptyArt = (width) => Array.from({ length: ROWS }, () => new Array(width).fill(0));
export const artWidth = (art) => Math.max(0, ...art.map((r) => r.length));

export function parseArt(text) {
  const lines = text.replace(/\r/g, "").replace(/\n+$/, "").split("\n");
  if (lines.length > ROWS) throw new Error(`The text file has ${lines.length} rows. Use 7 or fewer.`);
  const width = Math.max(...lines.map((l) => l.length));
  if (!width) throw new Error("The text file is empty.");
  if (width > 54) throw new Error(`The text file is ${width} columns wide. Use 54 or fewer.`);
  if (/[^ .0-4\n]/.test(lines.join("\n"))) throw new Error("Use only the characters . 0 1 2 3 4 in text files.");
  const top = Math.floor((ROWS - lines.length) / 2);
  const art = emptyArt(width);
  lines.forEach((l, y) => [...l].forEach((c, x) => { art[y + top][x] = Number(c) || 0; }));
  return art;
}
export const formatArt = (art) =>
  art.map((r) => Array.from(r, (v) => (v ? String(v) : ".")).join("")).join("\n") + "\n";

/** Remove empty columns on both sides. */
export function trimArt(art) {
  const w = artWidth(art);
  const used = [...Array(w).keys()].filter((x) => art.some((r) => r[x]));
  if (!used.length) return emptyArt(1);
  return art.map((r) => r.slice(used[0], used.at(-1) + 1));
}

/* Four base-36 characters per week, for share links. */
export function encodeArt(art) {
  let s = "";
  for (let x = 0; x < artWidth(art); x++) {
    let n = 0;
    for (let y = 0; y < ROWS; y++) n = n * 5 + (art[y][x] || 0);
    s += n.toString(36).padStart(4, "0");
  }
  return s.replace(/(0000)+$/, "");
}
export function decodeArt(s) {
  if (!/^([0-9a-z]{4}){1,54}$/.test(s)) return null;
  const art = emptyArt(s.length / 4);
  for (let x = 0; x < s.length / 4; x++) {
    let n = parseInt(s.slice(x * 4, x * 4 + 4), 36);
    if (n >= 5 ** ROWS) return null;
    for (let y = ROWS - 1; y >= 0; y--) { art[y][x] = n % 5; n = Math.floor(n / 5); }
  }
  return art;
}

/** GitHub shades a day by which quarter of the busiest day it falls in. */
export const levelFor = (count, max) => (count ? Math.min(4, Math.ceil((4 * count) / max)) : 0);

/**
 * Work out how many commits each painted day needs, given real activity ({date: count}).
 * Aims for the middle of each shade's band, and counts what's already there towards it.
 * `strength` is a name from STRENGTHS, or the number of commits wanted on the busiest day.
 * `scattered` holds exact commit counts for random activity, used as they are.
 * `earlier` holds commits from earlier drawings. They are part of `existing` too, but mustn't
 * raise the bar like real activity does, or every new drawing would need twice the commits.
 */
export function planCommits(art, range, existing = {}, strength = "strong", earlier = {}, scattered = {}) {
  const real = (iso) => Math.max(0, (existing[iso] || 0) - (earlier[iso] || 0));
  const before = (iso) => Math.max(existing[iso] || 0, earlier[iso] || 0);
  let busiest = 0, highest = 0;
  for (let t = range.first; t <= range.end; t += DAY) {
    busiest = Math.max(busiest, real(toISO(t)));
    highest = Math.max(highest, before(toISO(t)) + (scattered[toISO(t)] || 0));
  }
  // A day can't lose real commits, so the busiest day is never below what's already there.
  const top = typeof strength === "number" ? Math.max(4, strength, highest) : Math.max(8, Math.ceil(busiest * STRENGTHS[strength]), highest);
  const days = [];
  let skipped = 0;
  for (let x = 0; x < Math.max(range.weeks, artWidth(art)); x++) {
    for (let y = 0; y < ROWS; y++) {
      const shade = art[y][x] || 0;
      if (!shade) {
        const n = isOpen(range, x, y) && scattered[toISO(dateAt(range, x, y))];
        if (n) days.push([toISO(dateAt(range, x, y)), n]);
        continue;
      }
      if (!isOpen(range, x, y)) { skipped++; continue; }
      const iso = toISO(dateAt(range, x, y));
      const target = shade === 4 ? top : Math.round(((shade - 0.5) / 4) * top);
      if (target > before(iso)) days.push([iso, target - before(iso)]);
    }
  }
  const added = Object.fromEntries(days);
  const count = (iso) => before(iso) + (added[iso] || 0);
  let max = 0;
  for (let t = range.first; t <= range.end; t += DAY) max = Math.max(max, count(toISO(t)));
  const levels = emptyArt(range.weeks), counts = emptyArt(range.weeks);
  let wrong = 0, stray = 0, kept = 0;
  for (let x = 0; x < range.weeks; x++) {
    for (let y = 0; y < ROWS; y++) {
      const d = dateAt(range, x, y);
      if (d < range.first || d > range.end) { levels[y][x] = -1; continue; }
      counts[y][x] = count(toISO(d));
      levels[y][x] = levelFor(counts[y][x], max);
      const shade = art[y][x] || 0;
      if (shade && isOpen(range, x, y) && levels[y][x] !== shade) wrong++;
      if (!shade && levels[y][x] && !added[toISO(d)]) { if (real(toISO(d))) stray++; else kept++; }
    }
  }
  return { days, added, counts, levels, skipped, wrong, stray, kept, busiest, top, total: days.reduce((n, d) => n + d[1], 0) };
}

/** Validate a publish request. Returns the days sorted by date. */
export function checkDays(days, now = Date.now()) {
  if (!Array.isArray(days) || !days.length) throw new Error("Paint something first.");
  const last = toISO(now - DAY);
  const seen = new Set();
  let total = 0;
  for (const d of days) {
    if (!Array.isArray(d) || d.length !== 2) throw new Error("Invalid day.");
    const [iso, n] = d;
    if (typeof iso !== "string" || !/^\d{4}-\d\d-\d\d$/.test(iso) || Number.isNaN(fromISO(iso)) || toISO(fromISO(iso)) !== iso)
      throw new Error("Invalid date.");
    if (iso < `${FIRST_YEAR}-01-01` || iso > last) throw new Error(`${iso} is outside the days you can paint.`);
    if (seen.has(iso)) throw new Error(`${iso} is listed twice.`);
    if (!Number.isInteger(n) || n < 1) throw new Error("Invalid commit count.");
    seen.add(iso);
    total += n;
  }
  if (total > MAX_COMMITS)
    throw new Error(`That needs ${total.toLocaleString("en")} commits; the limit is ${MAX_COMMITS.toLocaleString("en")}. Choose a lighter strength or paint fewer days.`);
  return [...days].sort((a, b) => (a[0] < b[0] ? -1 : 1));
}
export function checkRepoName(name) {
  if (typeof name !== "string" || !/^[A-Za-z0-9_][A-Za-z0-9._-]{0,99}$/.test(name) || /\.git$/i.test(name))
    throw new Error("Use letters, numbers, dots, dashes or underscores for the repository name.");
  return name;
}
export function checkLogin(login) {
  if (typeof login !== "string" || !/^[A-Za-z0-9][A-Za-z0-9_-]{0,38}$/.test(login)) throw new Error("That isn't a valid GitHub username.");
  return login;
}
export const noreply = (id, login) => `${Number(id)}+${checkLogin(login)}@users.noreply.github.com`;
/** The README redraws every year in the repository from its commit counts. */
export function readmeFor(days) {
  const years = {};
  for (const [iso, n] of days) (years[iso.slice(0, 4)] ||= {})[iso] = n;
  const pictures = Object.keys(years).sort().map((year) => {
    const range = makeRange(Number(year), Date.UTC(Number(year) + 1, 1, 1));
    return `\n## ${year}\n\n\`\`\`text\n${formatArt(trimArt(artFromDays(years[year], range)))}\`\`\`\n`;
  });
  return `# Contribution graph art\n\nThe commits in this repository are generated. They decorate my GitHub\ncontribution graph and don't represent real work. Delete this repository to\nremove them.\n${pictures.join("")}`;
}
/** Turn commit counts back into shades. */
export function artFromDays(days, range) {
  const art = emptyArt(range.weeks);
  let max = 0;
  const each = (fn) => {
    for (let x = 0; x < range.weeks; x++) for (let y = 0; y < ROWS; y++) {
      const n = isOpen(range, x, y) && days[toISO(dateAt(range, x, y))];
      if (n) fn(x, y, n);
    }
  };
  each((x, y, n) => { max = Math.max(max, n); });
  each((x, y, n) => { art[y][x] = levelFor(n, max); });
  return art;
}
export const README_STARTS = ["# Contribution graph art\n", "# Graph art\n\nGenerated commits"];
const noon = (iso) => fromISO(iso) / 1000 + 43200;

/** Input for `git fast-import`. Everything interpolated here is validated ASCII. */
export function fastImport(days, { login, id }, readme, from = "", files = {}) {
  const all = Object.entries({ "README.md": readme, ...files });
  const who = `${checkLogin(login)} <${noreply(id, login)}>`;
  const out = [];
  for (const [iso, n] of days) {
    for (let i = 0; i < n; i++) {
      const when = `${noon(iso) + i} +0000`;
      out.push(`commit refs/heads/main\nauthor ${who} ${when}\ncommitter ${who} ${when}\ndata 4\nart\n`);
      if (out.length === 1) out.push((from && `from ${from}\n`) + all.map(([name, text]) => `M 100644 inline ${name}\ndata ${new TextEncoder().encode(text).length}\n${text}\n`).join(""));
    }
  }
  return out.join("");
}

/* ---------- Drawing codes: how the hosted page tells the GitHub Action what to paint ---------- */
const toBase64 = (s) => btoa(s).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
/** Pack a canvas into one short line of text. `erase` lists dates to clear first. */
export function encodeJob({ range, art, scattered = {}, erase = [], strength }) {
  const gone = new Set(erase), counts = [];
  let bits = "";
  for (let t = range.first; t <= range.end; t += DAY) {
    counts.push(scattered[toISO(t)] || "");
    bits += gone.has(toISO(t)) ? "1" : "0";
  }
  const hex = bits.match(/.{1,4}/g).map((b) => parseInt(b.padEnd(4, "0"), 2).toString(16)).join("");
  return `GP1-${toBase64(JSON.stringify({
    y: range.year || toISO(range.end), a: encodeArt(art), n: counts.join(",").replace(/,+$/, ""), e: hex.replace(/0+$/, ""), s: strength,
  }))}`;
}
/** Read a drawing code out of any text. Throws if it's missing or damaged. */
export function decodeJob(text, now = Date.now()) {
  const bad = new Error("The drawing code is missing or damaged. Send the drawing from Graph Painter again.");
  const found = String(text).match(/GP1-([A-Za-z0-9_-]{1,20000})/);
  if (!found) throw bad;
  let j;
  try { j = JSON.parse(atob(found[1].replace(/-/g, "+").replace(/_/g, "/"))); } catch { throw bad; }
  if (!j || [j.a, j.n, j.e].some((v) => typeof v !== "string")) throw bad;
  let range;
  if (Number.isInteger(j.y) && j.y >= FIRST_YEAR && j.y <= new Date(now).getUTCFullYear()) range = makeRange(j.y, now);
  else if (typeof j.y === "string" && /^\d{4}-\d\d-\d\d$/.test(j.y) && fromISO(j.y) <= now && fromISO(j.y) > now - 30 * DAY) range = makeRange(null, fromISO(j.y));
  else throw bad;
  const strength = Object.hasOwn(STRENGTHS, j.s) || (Number.isInteger(j.s) && j.s >= 4 && j.s <= 1000) ? j.s : null;
  const art = j.a ? decodeArt(j.a) : emptyArt(1);
  if (!strength || !art || !/^[0-9a-f]{0,93}$/.test(j.e) || !/^(\d{0,5},)*\d{0,5}$/.test(j.n)) throw bad;
  const scattered = {}, erase = [];
  const length = (range.end - range.first) / DAY + 1, counts = j.n.split(",");
  if (counts.length > length) throw bad;
  counts.forEach((n, i) => { if (Number(n)) scattered[toISO(range.first + i * DAY)] = Number(n); });
  [...j.e].forEach((h, i) => [8, 4, 2, 1].forEach((bit, k) => {
    if (parseInt(h, 16) & bit && i * 4 + k < length) erase.push(toISO(range.first + (i * 4 + k) * DAY));
  }));
  return { range, art, scattered, erase, strength };
}

/** A self-contained POSIX shell script, for people using the hosted page. */
export function shellScript(days, { login, id }, repo, isPrivate, readme) {
  checkRepoName(repo);
  const email = noreply(id, login);
  const total = days.reduce((n, d) => n + d[1], 0);
  return `#!/bin/sh
# Made with Graph Painter. Creates ${total} dated commits in a new folder called ${repo},
# then asks before putting anything on GitHub.
set -eu
REPO='${repo}'
LOGIN='${login}'
WHO='${login} <${email}>'

command -v git >/dev/null || { echo "Install git first: https://git-scm.com"; exit 1; }
if [ -e "$REPO" ]; then echo "A file or folder called $REPO already exists here. Move it, then try again."; exit 1; fi

commits() {
  first=1
  while read -r start count; do
    i=0
    while [ "$i" -lt "$count" ]; do
      when="$((start + i)) +0000"
      printf 'commit refs/heads/main\\nauthor %s %s\\ncommitter %s %s\\ndata 4\\nart\\n' "$WHO" "$when" "$WHO" "$when"
      if [ "$first" = 1 ]; then
        first=0
        printf 'M 100644 inline README.md\\ndata ${readme.length}\\n'
        cat <<'README_END'
${readme}README_END
        printf '\\n'
      fi
      i=$((i + 1))
    done
  done <<'DAYS_END'
${days.map(([iso, n]) => `${noon(iso)} ${n}`).join("\n")}
DAYS_END
}

git init -q "$REPO"
commits | git -C "$REPO" fast-import --quiet
git -C "$REPO" symbolic-ref HEAD refs/heads/main
git -C "$REPO" reset -q --hard
echo "Made ${total} commits in $REPO."

if command -v gh >/dev/null && [ "$(gh api user --jq .login 2>/dev/null)" = "$LOGIN" ]; then
  printf 'Create the ${isPrivate ? "private" : "public"} repository %s/%s and push now? [y/N] ' "$LOGIN" "$REPO"
  read -r answer || answer=n
  case "$answer" in
    y|Y|yes)
      gh repo create "$REPO" --${isPrivate ? "private" : "public"} --source="$REPO" --remote=origin --push
      echo "Done. Your graph can take a few minutes to update."
      exit 0 ;;
  esac
fi
echo "To publish: create an empty repository at https://github.com/new?name=$REPO and then run"
echo "  git -C $REPO remote add origin https://github.com/$LOGIN/$REPO.git"
echo "  git -C $REPO push -u origin main"
`;
}

/* ---------- Random activity ---------- */
/** Days that random activity may use: open, unused, and at least a day away from the drawing. */
export function freeDays(art, range, taken = () => false) {
  const near = (x, y) => [-1, 0, 1].some((dx) => [-1, 0, 1].some((dy) => art[y + dy]?.[x + dx]));
  const free = [];
  for (let x = 0; x < range.weeks; x++) for (let y = 0; y < ROWS; y++)
    if (isOpen(range, x, y) && !near(x, y) && !taken(toISO(dateAt(range, x, y)))) free.push([x, y]);
  return free;
}
/**
 * Spread exactly `commits` commits over exactly `days` random free days (fewer only if there
 * aren't enough). Busy and slow spells and quiet weekends decide which days are likelier.
 */
export function spreadActivity(free, range, { days, commits, quietWeekends = true, random = Math.random }) {
  const n = Math.min(days, free.length, commits);
  if (n < 1) return {};
  const roll = () => 1 - random(); // Never 0, so it's safe to take its logarithm.
  const mood = [];
  let m = 0.7, away = 0;
  for (let x = 0; x < range.weeks; x++) {
    m = Math.min(1, Math.max(0.3, m + (random() - 0.5) * 0.5));
    if (away) away--; else if (random() < 0.06) away = 1 + Math.floor(random() * 2);
    mood.push(away ? 0.05 : m);
  }
  // Weighted sampling without repeats: the smallest keys win.
  const picked = free
    .map(([x, y]) => ({ x, y, key: -Math.log(roll()) / (mood[x] * (quietWeekends && (y === 0 || y === 6) ? 0.25 : 1)) }))
    .sort((a, b) => a.key - b.key).slice(0, n);
  // Every day gets one commit. The rest is shared unevenly, then rounded so the total is exact.
  const share = picked.map(() => -Math.log(roll()));
  const sum = share.reduce((a, b) => a + b, 0) || 1, rest = commits - n;
  const exact = share.map((s) => (s / sum) * rest), whole = exact.map(Math.floor);
  let left = rest - whole.reduce((a, b) => a + b, 0);
  const order = exact.map((v, i) => [v - whole[i], i]).sort((a, b) => b[0] - a[0]);
  for (const [, i] of order) if (left-- > 0) whole[i]++;
  return Object.fromEntries(picked.map(({ x, y }, i) => [toISO(dateAt(range, x, y)), 1 + whole[i]]));
}

/* ---------- Text ---------- */
const GLYPHS = {
  A: ".#.|#.#|###|#.#|#.#", B: "##.|#.#|##.|#.#|##.", C: ".##|#..|#..|#..|.##", D: "##.|#.#|#.#|#.#|##.",
  E: "###|#..|##.|#..|###", F: "###|#..|##.|#..|#..", G: ".###|#...|#.##|#..#|.###", H: "#.#|#.#|###|#.#|#.#",
  I: "#|#|#|#|#", J: "..#|..#|..#|#.#|.#.", K: "#.#|#.#|##.|#.#|#.#", L: "#..|#..|#..|#..|###",
  M: "#...#|##.##|#.#.#|#...#|#...#", N: "#..#|##.#|#.##|#..#|#..#", O: "###|#.#|#.#|#.#|###",
  P: "###|#.#|###|#..|#..", Q: "####|#..#|#..#|#.##|####", R: "##.|#.#|##.|#.#|#.#", S: ".##|#..|.#.|..#|##.",
  T: "###|.#.|.#.|.#.|.#.", U: "#.#|#.#|#.#|#.#|###", V: "#.#|#.#|#.#|#.#|.#.", W: "#...#|#...#|#.#.#|##.##|#...#",
  X: "#.#|#.#|.#.|#.#|#.#", Y: "#.#|#.#|.#.|.#.|.#.", Z: "###|..#|.#.|#..|###",
  0: ".#.|#.#|#.#|#.#|.#.", 1: ".#|##|.#|.#|.#", 2: "##.|..#|.#.|#..|###", 3: "##.|..#|.#.|..#|##.",
  4: "#.#|#.#|###|..#|..#", 5: "###|#..|##.|..#|##.", 6: ".##|#..|###|#.#|###", 7: "###|..#|.#.|.#.|.#.",
  8: "###|#.#|###|#.#|###", 9: "###|#.#|###|..#|##.",
  " ": "..|..|..|..|..", "!": "#|#|#|.|#", "?": "##.|..#|.#.|...|.#.", ".": ".|.|.|.|#", ",": "..|..|..|.#|#.",
  "-": "...|...|###|...|...", "+": "...|.#.|###|.#.|...", ":": ".|#|.|#|.", "/": "..#|..#|.#.|#..|#..",
  "'": "#|#|.|.|.", "#": ".#.#.|#####|.#.#.|#####|.#.#.", "@": "####|#..#|#.##|#...|####",
  "<": "..#|.#.|#..|.#.|..#", ">": "#..|.#.|..#|.#.|#..", "_": "...|...|...|...|###", "=": "...|###|...|###|...",
};
const PLAIN = { "İ": "I", "ı": "I", "Ø": "O", "ß": "SS", "Æ": "AE", "Ł": "L" };
export function textToArt(text, shade = 4) {
  const chars = [...text].flatMap((c) => [...(PLAIN[c] || c.normalize("NFD").replace(/\p{M}/gu, "").toUpperCase())]);
  const missing = [...new Set(chars.filter((c) => !Object.hasOwn(GLYPHS, c)))];
  const glyphs = chars.filter((c) => Object.hasOwn(GLYPHS, c)).map((c) => GLYPHS[c].split("|"));
  if (!glyphs.length) return { art: null, missing };
  const art = Array.from({ length: ROWS }, () => []);
  glyphs.forEach((g, i) => {
    for (let y = 0; y < ROWS; y++) {
      const row = g[y - 1] || ".".repeat(g[0].length);
      if (i) art[y].push(0);
      for (const c of row) art[y].push(c === "#" ? shade : 0);
    }
  });
  return { art, missing };
}

/* ---------- Images ---------- */
/** Guess whether light areas are the subject (a pale drawing, or a dark background). */
export function guessInvert(data, w, h) {
  const at = (x, y) => { const i = (y * w + x) * 4; return [lum(data, i), data[i + 3]]; };
  const corners = [at(0, 0), at(w - 1, 0), at(0, h - 1), at(w - 1, h - 1)];
  if (corners.filter((c) => c[1] < 128).length >= 2) {
    let sum = 0, n = 0;
    for (let i = 0; i < data.length; i += 4) if (data[i + 3] > 127) { sum += lum(data, i); n++; }
    return n > 0 && sum / n > 0.6;
  }
  return corners.reduce((s, c) => s + c[0], 0) / 4 < 0.5;
}
const lum = (d, i) => (0.2126 * d[i] + 0.7152 * d[i + 1] + 0.0722 * d[i + 2]) / 255;

/** Shrink RGBA pixels to at most `rows` x `maxWidth` shades by averaging areas. */
export function imageToArt(data, w, h, { rows = 7, maxWidth = 53, invert = false, cutoff = 0.35, shades = 4 } = {}) {
  const ink = new Float32Array(w * h);
  let x0 = w, y0 = h, x1 = -1, y1 = -1;
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const i = (y * w + x) * 4;
    const v = (data[i + 3] / 255) * (invert ? lum(data, i) : 1 - lum(data, i));
    ink[y * w + x] = v;
    if (v >= Math.max(0.05, cutoff)) { x0 = Math.min(x0, x); x1 = Math.max(x1, x); y0 = Math.min(y0, y); y1 = Math.max(y1, y); }
  }
  if (x1 < 0) return null;
  const bw = x1 - x0 + 1, bh = y1 - y0 + 1;
  const scale = Math.min(rows / bh, maxWidth / bw);
  const cols = Math.max(1, Math.min(maxWidth, Math.round(bw * scale)));
  const lines = Math.max(1, Math.min(rows, Math.round(bh * scale)));
  const art = emptyArt(cols);
  const top = Math.floor((ROWS - lines) / 2);
  for (let r = 0; r < lines; r++) for (let c = 0; c < cols; c++) {
    const ax = x0 + (c * bw) / cols, bx = x0 + ((c + 1) * bw) / cols;
    const ay = y0 + (r * bh) / lines, by = y0 + ((r + 1) * bh) / lines;
    let sum = 0, area = 0;
    for (let y = Math.floor(ay); y < Math.min(h, Math.ceil(by)); y++) {
      const hy = Math.min(y + 1, by) - Math.max(y, ay);
      for (let x = Math.floor(ax); x < Math.min(w, Math.ceil(bx)); x++) {
        const a = hy * (Math.min(x + 1, bx) - Math.max(x, ax));
        sum += a * ink[y * w + x]; area += a;
      }
    }
    const v = sum / area;
    if (v < cutoff) continue;
    art[r + top][c] = shades === 1 ? 4 : Math.min(4, 1 + Math.floor(((v - cutoff) / Math.max(0.01, 1 - cutoff)) * 4));
  }
  return art;
}

/**
 * GitHub's graph counts only the newest 1,000 commits of a push to an existing branch, so big
 * drawings go up in several pushes. Takes commit ids, oldest first, and returns the last of each push.
 */
export function pushTips(ids, size = 900) {
  return ids.filter((_, i) => (i + 1) % size === 0 || i === ids.length - 1);
}

/**
 * GitHub lists every year back to the oldest one it has seen, and may keep them after the art is gone.
 * `joined` is the year the account was created, or null if unknown. Returns "" when there's no concern.
 */
export function yearWarning(year, joined, now = new Date().getUTCFullYear()) {
  if (!year || year >= (joined ?? now)) return "";
  const who = joined ? `You joined GitHub in ${joined}. Painting ${year}` : `If you joined GitHub after ${year}, painting it`;
  return `${who} adds every year from ${year} on to your profile, and those years may stay there even if you delete the drawing.`;
}
