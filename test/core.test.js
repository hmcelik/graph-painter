import assert from "node:assert/strict";
import { test } from "node:test";
import * as C from "../web/core.js";
import { SPRITES } from "../web/sprites.js";

const NOW = Date.parse("2026-12-26T09:00:00Z");
const crab = C.parseArt(SPRITES.Crab.replaceAll("|", "\n"));
const at = (art, dx) => art.map((r) => [...new Array(dx).fill(0), ...r]);

test("sprites are 7 even rows", () => {
  for (const [name, s] of Object.entries(SPRITES)) {
    const rows = s.split("|");
    assert.equal(rows.length, 7, name);
    assert.ok(rows.every((r) => r.length === rows[0].length), name);
  }
});
test("glyph rows are even for every supported character", () => {
  for (const c of "ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789 !?.,-+:/'#@<>_=") {
    const { art, missing } = C.textToArt(c);
    assert.deepEqual(missing, [], c);
    assert.ok(art.every((r) => r.length === art[0].length), c);
  }
  assert.deepEqual(C.textToArt("ı€").missing, ["€"]);
  assert.deepEqual(C.textToArt("çğş").art, C.textToArt("CGS").art);
});
test("year and rolling ranges start on Sunday and exclude today", () => {
  const y = C.makeRange(2025, NOW);
  assert.equal(C.toISO(y.start), "2024-12-29");
  assert.equal(y.weeks, 53);
  assert.equal(C.isOpen(y, 0, 0), false);
  assert.equal(C.isOpen(y, 0, 3), true);
  const r = C.makeRange(null, NOW);
  assert.equal(C.toISO(r.last), "2026-12-25");
  assert.equal(new Date(r.start).getUTCDay(), 0);
  assert.equal((r.end - r.first) / 86400000, 364);
  assert.equal(C.makeRange(2012, NOW).weeks, 53);
  assert.equal(C.makeRange(2028, Date.parse("2029-02-01")).weeks, 54);
});
test("art survives text and share links", () => {
  assert.deepEqual(C.parseArt(C.formatArt(crab)), crab);
  assert.deepEqual(C.decodeArt(C.encodeArt(crab)), crab);
  for (const bad of ["", "zzzz", "12", "<script>"]) assert.equal(C.decodeArt(bad), null);
  assert.throws(() => C.parseArt("5"));
  assert.throws(() => C.parseArt("1\n".repeat(8)));
});
test("shades follow GitHub's quarters of the busiest day", () => {
  // Counts and levels GitHub reported for a real year whose busiest day was 45.
  for (const [n, level] of [[1, 1], [9, 1], [13, 2], [22, 2], [23, 3], [32, 3], [35, 4], [45, 4]]) assert.equal(C.levelFor(n, 45), level);
});
test("planned commits reproduce the drawing over real activity", () => {
  const range = C.makeRange(2025, NOW);
  const four = C.parseArt("4321\n1234\n4321\n1234\n4321\n1234\n4321");
  const existing = {};
  for (let i = 0; i < 365; i += 3) existing[C.toISO(range.first + i * 86400000)] = 1 + (i % 25);
  for (const strength of ["strong", "bold"]) {
    const p = C.planCommits(at(four, 10), range, existing, strength);
    if (strength === "bold") assert.equal(p.wrong, 0);
    assert.equal(C.planCommits(at(four, 10), range, {}, strength).wrong, 0);
    assert.ok(p.days.length <= 28 && p.days.every((d) => d[1] > 0));
  }
});
test("repainting doesn't inflate the commits", () => {
  const range = C.makeRange(2025, NOW), real = { "2025-06-03": 20 };
  const first = C.planCommits(at(crab, 5), range, real);
  const earlier = Object.fromEntries(first.days), existing = { ...real };
  for (const [d, n] of first.days) existing[d] = (existing[d] || 0) + n;
  assert.equal(C.planCommits(at(crab, 5), range, existing, "strong", earlier).total, 0);
  assert.equal(C.planCommits(at(crab, 5), range, real, "strong", earlier).total, 0, "GitHub hasn't caught up yet");
  const second = C.planCommits(at(crab, 30), range, existing, "strong", earlier);
  assert.equal(second.total, first.total);
  assert.equal(second.kept, first.days.length);
  assert.equal(second.stray, 1);
});
test("random activity uses exactly the days and commits asked for", () => {
  let seed = 7;
  const random = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
  const range = C.makeRange(2022, NOW), empty = C.freeDays(C.emptyArt(54), range);
  assert.equal(empty.length, 365);
  const sum = (o) => Object.values(o).reduce((a, b) => a + b, 0);
  for (const [days, commits] of [[200, 800], [300, 300], [365, 5000], [1, 20000], [122, 225]]) for (let i = 0; i < 20; i++) {
    const s = C.spreadActivity(empty, range, { days, commits, random });
    assert.equal(Object.keys(s).length, days);
    assert.equal(sum(s), commits);
    assert.ok(Object.values(s).every((n) => Number.isInteger(n) && n >= 1));
    const p = C.planCommits(C.emptyArt(54), range, {}, "strong", {}, s);
    assert.equal(p.total, commits);
    assert.equal(p.stray, 0);
  }
  assert.equal(Object.keys(C.spreadActivity(empty.slice(0, 10), range, { days: 50, commits: 90, random })).length, 10);
  assert.notDeepEqual(C.spreadActivity(empty, range, { days: 50, commits: 90 }), C.spreadActivity(empty, range, { days: 50, commits: 90 }));
});
test("random activity keeps clear of the drawing and used days", () => {
  const range = C.makeRange(2025, NOW), base = at(crab, 20).map((r) => [...r, ...new Array(54 - r.length).fill(0)]);
  const free = C.freeDays(base, range, (d) => d < "2025-02-01");
  for (const [x, y] of free) {
    assert.ok(C.toISO(C.dateAt(range, x, y)) >= "2025-02-01");
    for (const dx of [-1, 0, 1]) for (const dy of [-1, 0, 1]) assert.ok(!base[y + dy]?.[x + dx]);
  }
  const s = C.spreadActivity(free, range, { days: 150, commits: 900 });
  const p = C.planCommits(base, range, {}, "strong", {}, s);
  assert.equal(p.wrong, 0);
  assert.equal(p.days.length, 150 + crab.flat().filter(Boolean).length);
});
test("the busiest day can be set exactly", () => {
  const range = C.makeRange(2022, NOW), four = at(C.parseArt("4321\n1234\n4321\n1234\n4321\n1234\n4321"), 10);
  for (const n of [4, 5, 7, 25, 225, 1000]) {
    const p = C.planCommits(four, range, {}, n);
    assert.equal(Math.max(...p.days.map((d) => d[1])), n);
    assert.equal(p.wrong, 0, `${n}`);
  }
  assert.equal(C.planCommits(four, range, { "2022-07-01": 30 }, 10).top, 30);
});
test("drawing codes survive an issue and reject damage", () => {
  const range = C.makeRange(2025, NOW);
  const scattered = C.spreadActivity(C.freeDays(at(crab, 5), range), range, { days: 200, commits: 3000 });
  const erase = ["2025-01-01", "2025-06-15", "2025-12-31"];
  const code = C.encodeJob({ range, art: at(crab, 5), scattered, erase, strength: "bold" });
  assert.ok(code.length < 3000, `${code.length}`);
  const job = C.decodeJob(`Hi\n\`\`\`\n${code}\n\`\`\``, NOW);
  assert.deepEqual([job.range, job.art, job.scattered, job.erase, job.strength], [range, at(crab, 5), scattered, erase, "bold"]);
  const rolling = C.makeRange(null, NOW);
  const later = C.decodeJob(C.encodeJob({ range: rolling, art: crab, strength: 25 }), NOW + 2 * 86400000);
  assert.deepEqual([later.range.first, later.strength], [rolling.first, 25]);
  const make = (o) => `GP1-${btoa(JSON.stringify({ y: 2025, a: "", n: "", e: "", s: "strong", ...o }))}`;
  assert.ok(C.decodeJob(make({}), NOW));
  for (const bad of ["", "GP1-", "GP1-!!", code.slice(0, 40), ...[{ y: 1990 }, { y: 2030 }, { y: "2020-01-01" }, { s: "constructor" }, { s: 1e9 }, { a: "zzzz" }, { n: "1,-2" }, { n: ",".repeat(400) }, { e: "g" }, { a: 5 }].map(make)])
    assert.throws(() => C.decodeJob(bad, NOW), /missing or damaged/, bad);
});
test("pixels outside the period are skipped", () => {
  const p = C.planCommits(C.parseArt("4\n4\n4\n4\n4\n4\n4"), C.makeRange(2025, NOW));
  assert.equal(p.skipped, 3);
  assert.equal(p.days.length, 4);
});
test("publish requests are validated", () => {
  const ok = [["2025-03-02", 3], ["2025-03-01", 1]];
  assert.deepEqual(C.checkDays(ok, NOW).map((d) => d[0]), ["2025-03-01", "2025-03-02"]);
  for (const bad of [[], null, [["2026-12-26", 1]], [["2025-02-30", 1]], [["2025-03-01", 0]], [["2025-03-01", 1.5]],
    [["2025-03-01", 20001]], [["1999-01-01", 1]], [["2025-03-01", 1], ["2025-03-01", 1]], [["2025-03-01\n", 1]]])
    assert.throws(() => C.checkDays(bad, NOW), JSON.stringify(bad));
  for (const bad of ["", "-x", "../x", "a b", "a'b", "x.git", ".."]) assert.throws(() => C.checkRepoName(bad), bad);
});

function picture(w, h, fn) {
  const d = new Uint8ClampedArray(w * h * 4);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) d.set(fn(x, y), (y * w + x) * 4);
  return d;
}
test("images become trimmed pixel art", () => {
  const isInk = (x, y) => { const c = Math.floor((x - 15) / 10), r = Math.floor((y - 20) / 10); return r >= 0 && r < 7 && c >= 0 && c < 11 && crab[r][c]; };
  const dark = picture(140, 110, (x, y) => (isInk(x, y) ? [0, 0, 0, 255] : [255, 255, 255, 255]));
  assert.equal(C.guessInvert(dark, 140, 110), false);
  assert.deepEqual(C.imageToArt(dark, 140, 110), crab);
  const light = picture(140, 110, (x, y) => (isInk(x, y) ? [255, 255, 255, 255] : [0, 0, 0, 255]));
  assert.equal(C.guessInvert(light, 140, 110), true);
  assert.deepEqual(C.imageToArt(light, 140, 110, { invert: true }), crab);
  const clear = picture(140, 110, (x, y) => (isInk(x, y) ? [255, 255, 255, 255] : [0, 0, 0, 0]));
  assert.equal(C.guessInvert(clear, 140, 110), true);
  assert.equal(C.imageToArt(picture(5, 5, () => [255, 255, 255, 255]), 5, 5), null);
  const wide = C.imageToArt(picture(500, 10, () => [0, 0, 0, 255]), 500, 10);
  assert.equal(C.artWidth(wide), 53);
});
test("warns only about years before the account existed", () => {
  assert.match(C.yearWarning(2008, 2022, 2026), /joined GitHub in 2022.*every year from 2008 on/);
  assert.equal(C.yearWarning(2022, 2022, 2026), "");
  assert.equal(C.yearWarning(null, 2022, 2026), "");
  assert.match(C.yearWarning(2008, null, 2026), /^If you joined GitHub after 2008/);
  assert.equal(C.yearWarning(2026, null, 2026), "");
});
