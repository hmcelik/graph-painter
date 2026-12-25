import * as C from "./core.js";
import { SPRITES } from "./sprites.js";

const $ = (id) => document.getElementById(id);
const token = document.querySelector('meta[name="local-token"]').content;
const local = Boolean(token);
const WIDE = 54;
const LIGHT = ["#eff2f5", "#aceebb", "#4ac26b", "#2da44e", "#116329"];
const DARK = ["#151b23", "#033a16", "#196c2e", "#2ea043", "#56d364"];
const fmt = (n) => n.toLocaleString("en");
const plural = (n, word) => `${fmt(n)} ${word}${n === 1 ? "" : "s"}`;
const copy = (a) => a.map((r) => [...r]);

const store = {
  get(k) { try { return localStorage.getItem(k); } catch { return null; } },
  set(k, v) { try { localStorage.setItem(k, v); } catch { /* Private browsing: skip autosave. */ } },
};
function fit(art) {
  const out = C.emptyArt(WIDE);
  art.forEach((r, y) => r.forEach((v, x) => { if (x < WIDE) out[y][x] = v; }));
  return out;
}

const shared = () => C.decodeArt(new URLSearchParams(location.hash.slice(1)).get("art") || "");
const dropHash = () => history.replaceState(null, "", location.pathname + location.search);
let art = fit(shared() || C.decodeArt(store.get("art") || "") || C.emptyArt(1));
if (location.hash) {
  // Keep the shared drawing, but drop the link so a reload doesn't undo later edits.
  store.set("art", C.encodeArt(art));
  dropHash();
}
addEventListener("hashchange", () => {
  const next = shared();
  if (next) { change(() => { art = fit(next); }); dropHash(); }
});
let range, plan, user = null, existing = {}, earlier = {}, repos = [], existingState = "none";
let shade = 4, tool = "brush", stamp = null, hover = null, focus = [0, 0];
let noise = {}; // Random activity: exact commits per date, kept apart from the drawing.
try { noise = JSON.parse(store.get("noise")) || {}; } catch { /* Start without any. */ }
let erased = new Set(), pastArt = C.emptyArt(WIDE);
let undo = [], redo = [], cells = [], stroke = null, source = null, dark = false, numbers = false, publishing = false;

async function api(path, options = {}) {
  let res;
  try { res = await fetch(`/api/${path}`, { ...options, headers: { "X-Token": token, "Content-Type": "application/json" } }); }
  catch { throw new Error("Graph Painter stopped running. Start it again in your terminal, then reload."); }
  const body = await res.json();
  if (!res.ok) throw new Error(body.error);
  return body;
}

/* ---------- Editing ---------- */
// An undo step holds the canvas, the random activity and which earlier pixels are erased.
const snap = () => ({ art: copy(art), erased: new Set(erased), noise: { ...noise } });
const same = (s) => C.formatArt(s.art) === C.formatArt(art) && s.erased.size === erased.size && [...s.erased].every((d) => erased.has(d))
  && JSON.stringify(s.noise) === JSON.stringify(noise);
function save() {
  store.set("art", C.encodeArt(art));
  store.set("noise", JSON.stringify(noise));
  store.set("erased", JSON.stringify({ repo: $("target").value, year: range.year, days: [...erased] }));
}
function commit(before) {
  if (same(before)) return;
  undo.push(before);
  if (undo.length > 200) undo.shift();
  redo = [];
  save();
  render();
}
function change(fn) { const before = snap(); fn(); commit(before); }
function step(from, to) {
  if (!from.length) return;
  to.push(snap());
  ({ art, erased, noise } = from.pop());
  save();
  render();
}
const target = () => repos.find((r) => r.name === $("target").value);
const isoAt = (x, y) => C.toISO(C.dateAt(range, x, y));
/** An earlier pixel in the chosen repository that is still in place. */
const isPast = (x, y) => Boolean(pastArt[y][x]) && !erased.has(isoAt(x, y));
const shown = (x, y) => art[y][x] || (isPast(x, y) ? pastArt[y][x] : noise[isoAt(x, y)] ? plan.levels[y][x] : 0);
function put(x, y, s) {
  if (!C.isOpen(range, x, y)) return;
  if (isPast(x, y)) {
    // Only the local app can erase. The site can still make an earlier pixel darker.
    if (local) erased.add(isoAt(x, y));
    else if (s && s <= pastArt[y][x]) return;
  }
  delete noise[isoAt(x, y)];
  art[y][x] = s;
}
const paint = (x, y) => put(x, y, stroke ? stroke.shade : ink());
const ink = () => (tool === "eraser" ? 0 : shade);
function line([x0, y0], [x1, y1]) {
  const n = Math.max(Math.abs(x1 - x0), Math.abs(y1 - y0), 1);
  for (let i = 0; i <= n; i++) paint(Math.round(x0 + ((x1 - x0) * i) / n), Math.round(y0 + ((y1 - y0) * i) / n));
}
function fill(x, y) {
  const from = shown(x, y);
  if (from === shade) return;
  const todo = [[x, y]];
  while (todo.length) {
    const [a, b] = todo.pop();
    if (b < 0 || b > 6 || !C.isOpen(range, a, b) || shown(a, b) !== from) continue;
    put(a, b, shade);
    todo.push([a + 1, b], [a - 1, b], [a, b + 1], [a, b - 1]);
  }
}
function shifted(base, dx, dy) {
  const out = C.emptyArt(WIDE);
  base.forEach((r, y) => r.forEach((v, x) => { if (v && out[y + dy] && x + dx >= 0 && x + dx < WIDE) out[y + dy][x + dx] = v; }));
  return out;
}
const bounds = () => {
  const xs = [...Array(WIDE).keys()].filter((x) => art.some((r) => r[x]));
  return xs.length ? [xs[0], xs.at(-1)] : null;
};
function stampAt(x) {
  const w = C.artWidth(stamp);
  const left = Math.max(0, Math.min(range.weeks - w, x - Math.floor(w / 2)));
  const spots = [];
  stamp.forEach((r, y) => r.forEach((v, i) => { if (v) spots.push([left + i, y, v]); }));
  return spots;
}
function placeStamp(x) {
  change(() => stampAt(x).forEach(([a, b, v]) => put(a, b, v)));
  endStamp();
}
function startStamp(piece, name) {
  stamp = C.trimArt(piece);
  hover = null;
  const wide = C.artWidth(stamp) > range.weeks;
  if (wide) stamp = stamp.map((r) => r.slice(0, range.weeks));
  $("placing").hidden = false;
  $("hint").textContent = `Click the canvas to place the ${name}.${wide ? " It's too wide, so the end is cut off." : ""}`;
  render();
  $("grid").scrollIntoView({ block: "nearest" });
}
function endStamp() { stamp = null; $("placing").hidden = true; hintDefault(); render(); }
function hintDefault() {
  $("hint").textContent = range.year ? "Drag to paint. Dots mark real contributions, and squares with a white center are earlier drawings."
    : "Drag to paint. This view is what visitors see first, but the drawing slides left every week. Choose a year to keep it still.";
  if (!local) $("hint").textContent = $("hint").textContent.replace("Dots mark real contributions, and squares with a white center are earlier drawings.", "Squares with a white center are already on your graph, and can only get darker here.");
}

/* ---------- Canvas ---------- */
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const DAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
function buildGrid() {
  const grid = $("grid");
  grid.style.setProperty("--weeks", range.weeks);
  grid.replaceChildren();
  cells = [];
  const monthOf = (x, y) => new Date(C.dateAt(range, x, y)).getUTCMonth();
  const head = document.createElement("div");
  head.setAttribute("role", "row");
  head.setAttribute("aria-hidden", "true");
  head.append(document.createElement("span"));
  for (let x = 0; x < range.weeks; x++) {
    const m = document.createElement("span");
    m.className = "month";
    const starts = x === 0 ? monthOf(0, 6) === monthOf(2, 0) : monthOf(x, 6) !== monthOf(x - 1, 6);
    if (starts && x < range.weeks - 1) m.textContent = MONTHS[monthOf(x, 6)];
    head.append(m);
  }
  grid.append(head);
  for (let y = 0; y < 7; y++) {
    const row = document.createElement("div");
    row.setAttribute("role", "row");
    const label = document.createElement("span");
    label.className = "weekday";
    label.setAttribute("role", "rowheader");
    label.textContent = DAYS[y];
    row.append(label);
    cells.push([]);
    for (let x = 0; x < range.weeks; x++) {
      const c = document.createElement("div");
      c.setAttribute("role", "gridcell");
      c.dataset.x = x;
      c.dataset.y = y;
      c.tabIndex = -1;
      row.append(c);
      cells[y].push(c);
    }
    grid.append(row);
  }
  focus = [Math.min(focus[0], range.weeks - 1), focus[1]];
}
const NAMES = ["empty", "lightest", "light", "dark", "darkest"];
function render() {
  const choice = document.querySelector("[name=strength]:checked").value;
  const strength = choice === "custom" ? customBusiest() : choice;
  $("custom-field").hidden = choice !== "custom";
  const real = local ? existing : manualBusiest();
  // Plan as if the erased commits were already gone.
  const left = { ...real }, kept = { ...earlier };
  for (const d of erased) {
    const n = target()?.days[d] || 0;
    left[d] = Math.max(0, (left[d] || 0) - n);
    kept[d] = Math.max(0, (kept[d] || 0) - n);
  }
  plan = C.planCommits(art, range, left, strength, kept, noise);
  const scattered = noiseDays();
  $("noise-go").textContent = scattered.length ? "Spread again" : "Spread randomly";
  $("noise-remove").hidden = !scattered.length;
  const ghost = new Map((stamp && hover ? stampAt(hover[0]) : []).map(([x, y, v]) => [`${x},${y}`, v]));
  for (let y = 0; y < 7; y++) for (let x = 0; x < range.weeks; x++) {
    const c = cells[y][x], g = ghost.get(`${x},${y}`), open = C.isOpen(range, x, y);
    const iso = isoAt(x, y), old = earlier[iso] || 0, past = open && isPast(x, y), n = local ? Math.max(0, (existing[iso] || 0) - old) : 0;
    const s = open ? g || shown(x, y) : 0;
    const cls = ["cell", x === 0 && "left", y === 0 && "top", !open && "closed", g && "ghost", open && n && "real", past && !art[y][x] && !g && "earlier"].filter(Boolean).join(" ");
    if (c.className !== cls) c.className = cls;
    if (c.dataset.s !== String(s)) c.dataset.s = s;
    const label = `${iso}, ${open ? NAMES[s] : "can't be painted"}${n ? `, ${plural(n, "real contribution")}` : ""}${old ? `, ${plural(old, "commit")} from an earlier drawing${erased.has(iso) ? ", will be erased" : ""}` : ""}`;
    if (c.title !== label) { c.title = label; c.setAttribute("aria-label", label); }
    c.tabIndex = focus[0] === x && focus[1] === y ? 0 : -1;
  }
  $("grid").dataset.mode = tool;
  $("undo").disabled = !undo.length;
  $("redo").disabled = !redo.length;
  $("lift-field").hidden = !local || !pastArt.some((r, y) => r.some((v, x) => v && isPast(x, y)));
  const empty = !bounds();
  noteFree();
  for (const id of ["center", "flip", "clear", "save", "share"]) $(id).disabled = id === "clear" ? empty && !scattered.length : empty;
  drawPreview();
  const over = plan.total > C.MAX_COMMITS;
  $("go").disabled = $("script").disabled = !(plan.total || erased.size) || over || publishing || existingState === "loading";
  $("script").hidden = Boolean($("target").value);
  if (local && !user) $("go").disabled = true;
  forecast(over);
}
const customBusiest = () => Math.min(1000, Math.max(4, Math.floor(Number($("custom").value)) || 4));
function manualBusiest() {
  const n = Math.min(5000, Math.max(0, Math.floor(Number($("busiest").value)) || 0));
  if (!n) return {};
  // The date is unknown, so assume it falls on an unpainted day.
  for (let x = 0; x < range.weeks; x++) for (let y = 0; y < 7; y++)
    if (C.isOpen(range, x, y) && !art[y][x]) return { [C.toISO(C.dateAt(range, x, y))]: n };
  return {};
}
function forecast(over) {
  const p = plan, parts = [];
  if (erased.size) parts.push(`${plural(erased.size, "earlier pixel")} will be erased or redrawn on GitHub when you publish.`);
  if (!p.total && !erased.size) parts.push(p.skipped ? "Everything you've painted is outside this period. Use Center or Move to bring it back." : bounds() ? "Everything you've painted is already on your graph." : "Paint something to see how it will look.");
  else if (p.total) {
    parts.push(`${plural(p.total, "new commit")} on ${plural(p.days.length, "day")}.`);
    if (!$("custom-field").hidden && p.top > customBusiest()) parts.push(`A day this period already has ${fmt(p.top)} commits, so that's the lowest the busiest day can be.`);
    if (over) parts.push(`The limit is ${fmt(C.MAX_COMMITS)}. Choose a lighter strength or paint fewer days.`);
    if (p.skipped) parts.push(`${plural(p.skipped, "pixel")} outside this period will be left out.`);
    if (p.wrong) parts.push(`${plural(p.wrong, "pixel")} will show in a different shade than you painted, because GitHub shades days relative to your busiest one.`);
    if (local && p.stray) parts.push(`${plural(p.stray, "day")} of real activity will show around the drawing.`);
    if (p.kept) parts.push(`${plural(p.kept, "pixel")} from earlier drawings will stay.`);
  }
  if (existingState === "loading") parts.push("Loading your real contributions.");
  if (existingState === "failed") parts.push("Your real contributions couldn't be loaded, so the preview leaves them out.");
  $("forecast").textContent = parts.join(" ");
}
function drawPreview() {
  const c = $("preview"), { S, G, P } = previewSize(), colors = dark ? DARK : LIGHT, r = devicePixelRatio || 1;
  const w = P * 2 + range.weeks * (S + G) - G, h = P * 2 + 7 * (S + G) - G;
  c.width = w * r; c.height = h * r;
  c.style.width = `${w}px`; c.style.height = `${h}px`;
  const g = c.getContext("2d");
  g.scale(r, r);
  g.fillStyle = dark ? "#0d1117" : "#ffffff";
  g.fillRect(0, 0, w, h);
  plan.levels.forEach((row, y) => row.forEach((l, x) => {
    if (l < 0) return;
    g.fillStyle = colors[l];
    g.beginPath();
    g.roundRect(P + x * (S + G), P + y * (S + G), S, S, 2);
    g.fill();
    const n = plan.counts[y][x];
    if (!numbers || !n) return;
    g.fillStyle = dark ? (l > 2 ? "#0d1117" : "#ffffff") : l > 2 ? "#ffffff" : "#1c2c4c";
    g.font = `600 ${n > 999 ? 8 : n > 99 ? 10 : 11}px "Avenir Next", "Segoe UI", sans-serif`;
    g.textAlign = "center";
    g.textBaseline = "middle";
    g.fillText(n, P + x * (S + G) + S / 2, P + y * (S + G) + S / 2 + 0.5);
  }));
  readout();
}
const previewSize = () => (numbers ? { S: 22, G: 3, P: 12 } : { S: 10, G: 3, P: 12 });
let pointed = null;
function readout() {
  const [x, y] = pointed || [];
  if (!pointed || !plan.levels[y] || !(plan.levels[y][x] >= 0)) { $("readout").textContent = "Point at a square to see its commits."; return; }
  const iso = isoAt(x, y), total = plan.counts[y][x], fresh = plan.added[iso] || 0, rest = total - fresh;
  const date = new Date(C.dateAt(range, x, y)).toLocaleDateString("en", { weekday: "short", day: "numeric", month: "short", year: "numeric", timeZone: "UTC" });
  $("readout").textContent = `${date}: ${plural(total, "commit")}${fresh && rest ? ` (${fmt(fresh)} new, ${fmt(rest)} already there)` : fresh ? ", all new" : total ? ", already there" : ""}`;
}
function pointAt(e) {
  const { S, G, P } = previewSize(), b = $("preview").getBoundingClientRect();
  const x = Math.floor((e.clientX - b.left - P + G / 2) / (S + G)), y = Math.floor((e.clientY - b.top - P + G / 2) / (S + G));
  pointed = x >= 0 && x < range.weeks && y >= 0 && y < 7 ? [x, y] : null;
  readout();
}
$("preview").addEventListener("pointermove", pointAt);
$("preview").addEventListener("pointerdown", pointAt);
function thumb(canvas, piece, size) {
  canvas.width = C.artWidth(piece) * size; canvas.height = 7 * size;
  const g = canvas.getContext("2d");
  piece.forEach((r, y) => r.forEach((v, x) => { if (v) { g.fillStyle = LIGHT[v]; g.fillRect(x * size, y * size, size, size); } }));
}

/* ---------- Pointer and keyboard ---------- */
const cellAt = (e) => {
  const c = document.elementFromPoint(e.clientX, e.clientY)?.closest?.(".cell");
  return c ? [Number(c.dataset.x), Number(c.dataset.y)] : null;
};
$("grid").addEventListener("pointerdown", (e) => {
  const at = cellAt(e);
  if (!at || e.button) return;
  focus = at;
  if (stamp) return placeStamp(at[0]);
  if (tool === "fill") return C.isOpen(range, ...at) && change(() => fill(...at));
  stroke = { before: snap(), from: at, last: at, shade: ink(), moving: tool === "move" };
  if (!stroke.moving) paint(...at);
  render();
});
addEventListener("pointermove", (e) => {
  if (!stroke && !stamp) return;
  const at = cellAt(e);
  if (stamp) {
    if (String(at) !== String(hover)) { hover = at; render(); }
    return;
  }
  if (!at || String(at) === String(stroke.last)) return;
  if (stroke.moving) art = shifted(stroke.before.art, at[0] - stroke.from[0], at[1] - stroke.from[1]);
  else line(stroke.last, at);
  stroke.last = at;
  render();
});
function endStroke() { if (stroke) { const { before } = stroke; stroke = null; commit(before); } }
addEventListener("pointerup", endStroke);
addEventListener("pointercancel", endStroke);
$("grid").addEventListener("keydown", (e) => {
  const move = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] }[e.key];
  if (move) {
    e.preventDefault();
    if (tool === "move" && !stamp) return change(() => { art = shifted(art, ...move); });
    focus = [Math.max(0, Math.min(range.weeks - 1, focus[0] + move[0])), Math.max(0, Math.min(6, focus[1] + move[1]))];
    if (stamp) hover = focus;
    render();
    cells[focus[1]][focus[0]].focus();
  } else if (e.key === " " || e.key === "Enter") {
    e.preventDefault();
    if (stamp) placeStamp(focus[0]);
    else if (C.isOpen(range, ...focus) && tool !== "move") change(() => (tool === "fill" ? fill(...focus) : paint(...focus)));
  }
});
addEventListener("keydown", (e) => {
  if ($("confirm").open || (e.target.matches("input, select") && !["radio", "checkbox", "range"].includes(e.target.type))) return;
  const key = e.key.toLowerCase();
  if (e.metaKey || e.ctrlKey) {
    if (key === "z") { e.preventDefault(); if (e.shiftKey) step(redo, undo); else step(undo, redo); }
    if (key === "y") { e.preventDefault(); step(redo, undo); }
    return;
  }
  if (e.altKey) return;
  if (key === "escape" && stamp) endStamp();
  if (/^[0-4]$/.test(key)) setShade(Number(key));
  const t = { b: "brush", e: "eraser", f: "fill", v: "move" }[key];
  if (t) setTool(t);
});

/* ---------- Tools ---------- */
function setShade(n) {
  if (!n) return setTool("eraser");
  shade = n;
  setTool(tool === "fill" ? "fill" : "brush");
}
function setTool(t) {
  tool = t;
  for (const b of document.querySelectorAll("[data-tool]")) b.setAttribute("aria-pressed", b.dataset.tool === t);
  for (const b of $("shades").children) b.setAttribute("aria-pressed", t !== "eraser" && Number(b.dataset.s) === shade);
  if (stamp) endStamp(); else render();
}
["Lightest", "Light", "Dark", "Darkest"].forEach((name, i) => {
  const s = i + 1;
  const b = document.createElement("button");
  b.type = "button"; b.className = "shade"; b.dataset.s = s; b.textContent = s;
  b.title = `${name} (${s})`;
  b.setAttribute("aria-label", name);
  b.setAttribute("aria-pressed", s === shade);
  b.onclick = () => setShade(s);
  $("shades").append(b);
});
document.querySelectorAll("[data-tool]").forEach((b) => { b.onclick = () => setTool(b.dataset.tool); });
$("undo").onclick = () => step(undo, redo);
$("redo").onclick = () => step(redo, undo);
$("clear").onclick = () => change(() => { art = C.emptyArt(WIDE); for (const [d] of noiseDays()) delete noise[d]; });
$("flip").onclick = () => change(() => {
  const [a, b] = bounds();
  art = art.map((r) => r.map((_, x) => (x >= a && x <= b ? r[a + b - x] : 0)));
});
$("center").onclick = () => change(() => {
  const [a, b] = bounds();
  art = shifted(art, Math.floor((range.weeks - (b - a + 1)) / 2) - a, 0);
});
$("place-center").onclick = () => placeStamp(Math.floor(range.weeks / 2));
$("place-cancel").onclick = endStamp;

for (const [name, rows] of Object.entries(SPRITES)) {
  const piece = C.parseArt(rows.replaceAll("|", "\n"));
  const b = document.createElement("button"), c = document.createElement("canvas");
  thumb(c, piece, 4);
  b.type = "button"; b.title = name; b.setAttribute("aria-label", `Add ${name.toLowerCase()}`);
  b.append(c);
  b.onclick = () => startStamp(piece, name.toLowerCase());
  $("sprites").append(b);
}
$("text-form").onsubmit = (e) => {
  e.preventDefault();
  const { art: piece, missing } = C.textToArt($("text").value, shade || 4);
  $("text-note").textContent = missing.length ? `No pixel letters for: ${missing.join(" ")}` : "";
  if (piece) startStamp(piece, "text");
};

const noiseDays = () => Object.entries(noise).filter(([d]) => C.fromISO(d) >= range.first && C.fromISO(d) <= range.last);
const freeNow = () => C.freeDays(art, range, (d) => {
  const n = erased.has(d) ? target()?.days[d] || 0 : 0;
  return Math.max(existing[d] || 0, earlier[d] || 0) > n;
});
function noteFree() {
  const used = noiseDays(), total = used.reduce((s, d) => s + d[1], 0);
  $("noise-note").textContent = used.length
    ? `${plural(total, "commit")} spread over ${plural(used.length, "day")}. The busiest has ${fmt(Math.max(...used.map((d) => d[1])))}. Spread again for a different pattern.`
    : `${plural(freeNow().length, "day")} free in this period. Your drawing and real activity stay as they are.`;
}
$("noise").onsubmit = (e) => {
  e.preventDefault();
  if (stamp) endStamp();
  const days = Number($("noise-days").value), commits = Number($("noise-commits").value), free = freeNow();
  if (commits < days) { $("noise-note").textContent = `${plural(days, "day")} need at least ${plural(days, "commit")}. Raise the total or use fewer days.`; return; }
  if (!free.length) { $("noise-note").textContent = "There are no free days in this period. Clear some space first."; return; }
  change(() => {
    // Replace the last spread for this period instead of adding to it.
    for (const [d] of noiseDays()) delete noise[d];
    Object.assign(noise, C.spreadActivity(free, range, { days, commits, quietWeekends: $("noise-weekends").checked }));
  });
  if (free.length < days) $("noise-note").textContent = `Only ${plural(free.length, "day")} are free, so the ${plural(commits, "commit")} went on those.`;
};
$("noise-remove").onclick = () => change(() => { for (const [d] of noiseDays()) delete noise[d]; });

/* ---------- Files ---------- */
async function openFile(file) {
  $("file-note").textContent = "";
  try {
    if (file.type.startsWith("image/")) {
      const url = URL.createObjectURL(file);
      try {
        const img = new Image();
        img.src = url;
        await img.decode().catch(() => { throw new Error("That image can't be opened. Try a PNG, JPEG or SVG."); });
        const iw = img.naturalWidth || 300, ih = img.naturalHeight || 300, k = Math.min(1, 700 / Math.max(iw, ih));
        const c = document.createElement("canvas");
        c.width = Math.max(1, Math.round(iw * k)); c.height = Math.max(1, Math.round(ih * k));
        const g = c.getContext("2d", { willReadFrequently: true });
        g.drawImage(img, 0, 0, c.width, c.height);
        source = { data: g.getImageData(0, 0, c.width, c.height).data, w: c.width, h: c.height };
      } finally { URL.revokeObjectURL(url); }
      $("img-invert").checked = C.guessInvert(source.data, source.w, source.h);
      $("image").hidden = false;
      convert();
      $("image").scrollIntoView({ block: "nearest" });
    } else {
      if (file.size > 5000) throw new Error("That text file is too large to be a drawing.");
      startStamp(C.parseArt(await file.text()), "drawing");
    }
  } catch (e) { $("file-note").textContent = e.message; }
}
function convert() {
  const piece = C.imageToArt(source.data, source.w, source.h, {
    rows: Number($("img-rows").value), maxWidth: Math.min(53, range.weeks), invert: $("img-invert").checked,
    cutoff: 1 - Number($("img-keep").value) / 100, shades: $("img-shades").checked ? 4 : 1,
  });
  $("image").querySelector("button").disabled = !piece;
  thumb($("image-preview"), piece || C.emptyArt(7), 8);
  $("file-note").textContent = piece ? "" : "Nothing is left at this setting. Raise Detail kept or switch Draw the light parts.";
  return piece;
}
$("image").addEventListener("input", convert);
$("image").onsubmit = (e) => { e.preventDefault(); const p = convert(); if (p) { startStamp(p, "image"); } };
$("file").onchange = (e) => { const [f] = e.target.files; if (f) openFile(f); e.target.value = ""; };
addEventListener("dragover", (e) => { if (e.dataTransfer.types.includes("Files")) { e.preventDefault(); document.body.classList.add("dropping"); } });
addEventListener("dragleave", (e) => { if (!e.relatedTarget) document.body.classList.remove("dropping"); });
addEventListener("drop", (e) => { document.body.classList.remove("dropping"); const [f] = e.dataTransfer.files; if (f) { e.preventDefault(); openFile(f); } });
addEventListener("paste", (e) => { const [f] = e.clipboardData.files; if (f) { e.preventDefault(); openFile(f); } });
function download(name, text) {
  const a = document.createElement("a");
  a.href = URL.createObjectURL(new Blob([text], { type: "text/plain" }));
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}
$("save").onclick = () => download("graph-art.txt", C.formatArt(C.trimArt(art)));
$("share").onclick = async () => {
  const link = `${location.href.split("#")[0]}#art=${C.encodeArt(art)}`;
  try { await navigator.clipboard.writeText(link); $("file-note").textContent = local ? "Copied. This link works on computers running Graph Painter." : "Copied the share link."; }
  catch { history.replaceState(null, "", link); $("file-note").textContent = "The share link is in your address bar."; }
};

/* ---------- Year, preview and publishing ---------- */
let loading = 0;
async function loadYear() {
  range = C.makeRange(Number($("year").value) || null);
  store.set("year", $("year").value);
  buildGrid();
  resetPast();
  if (stamp) endStamp(); else hintDefault();
  existing = {};
  existingState = user ? "loading" : "none";
  render();
  if (!user) return;
  const mine = ++loading;
  try {
    const { days } = await api(`contributions?from=${C.toISO(range.first)}&to=${C.toISO(range.end)}`);
    if (mine !== loading) return;
    existing = days;
    existingState = "loaded";
  } catch {
    if (mine !== loading) return;
    existingState = "failed";
  }
  render();
}
$("year").append(new Option("the last 12 months", ""));
for (let y = new Date().getUTCFullYear(); y >= C.FIRST_YEAR; y--) $("year").append(new Option(y, y));
$("year").value = store.get("year") || "";
if ($("year").selectedIndex < 0) $("year").value = "";
$("year").onchange = loadYear;
$("strength").onchange = render;
$("custom").oninput = render;
$("custom").onblur = () => { $("custom").value = customBusiest(); };
$("busiest").oninput = render;
$("numbers").onclick = () => { numbers = !numbers; $("numbers").setAttribute("aria-pressed", numbers); drawPreview(); };
$("theme").onclick = () => { dark = !dark; $("theme").setAttribute("aria-pressed", dark); drawPreview(); };
document.querySelectorAll("[name=vis]").forEach((r) => { r.onchange = () => { $("vis-note").hidden = !isPrivate(); }; });
/** Load the chosen repository's pixels for this period. Undo can't cross repositories or periods. */
function resetPast() {
  pastArt = fit(target() ? C.artFromDays(target().days, range) : C.emptyArt(1));
  erased = new Set();
  undo = [];
  redo = [];
}
$("lift").onclick = () => change(() => {
  for (let y = 0; y < 7; y++) for (let x = 0; x < range.weeks; x++)
    if (isPast(x, y)) put(x, y, art[y][x] || pastArt[y][x]);
});
$("wipe").onclick = () => change(() => {
  for (let y = 0; y < 7; y++) for (let x = 0; x < range.weeks; x++) if (isPast(x, y)) erased.add(isoAt(x, y));
});
function showTarget() {
  const old = local && Boolean($("target").value);
  $("repo-field").hidden = old;
  $("vis-field").hidden = old || !local;
  $("repo").disabled = old;
  $("vis-note").hidden = old || !isPrivate();
  render();
}
$("target").onchange = () => { resetPast(); save(); showTarget(); };
function setRepos(list, pick) {
  repos = list;
  earlier = {};
  for (const r of repos) for (const [d, n] of Object.entries(r.days)) earlier[d] = (earlier[d] || 0) + n;
  $("target").replaceChildren(...repos.map((r) => new Option(`Add to ${r.name}${r.private ? " (private)" : ""}`, r.name)), new Option("Create a new repository", ""));
  $("target").value = pick ?? repos[0]?.name ?? "";
  $("target-field").hidden = !local || !repos.length;
  // Suggest a name that isn't taken by an earlier drawing.
  let name = $("repo").value, i = 2;
  while (local && repos.some((r) => r.name === name)) name = `my-graph-art-${i++}`;
  $("repo").value = name;
  resetPast();
  showTarget();
}
const isPrivate = () => document.querySelector("[name=vis]:checked").value === "private";

function result(nodes, error = false) {
  $("result").className = error ? "error" : "";
  $("result").replaceChildren(...[nodes].flat());
}
function link(text, href) {
  const a = document.createElement("a");
  a.textContent = text; a.href = href; a.target = "_blank"; a.rel = "noopener";
  return a;
}
function showYearWarning(text) {
  $("confirm-year").textContent = text;
  $("confirm-year").hidden = !text;
}
$("publish").onsubmit = async (e) => {
  e.preventDefault();
  if ($("go").disabled) return;
  if (!local) return send();
  const old = $("target").value;
  try { if (!old) C.checkRepoName($("repo").value); if (plan.total || !erased.size) C.checkDays(plan.days); } catch (err) { return result(err.message, true); }
  const when = range.year || "the last 12 months";
  $("confirm-undo").textContent = old ? `To remove it later, delete ${old} on GitHub. That removes every drawing in it.` : "To remove it later, delete the repository on GitHub.";
  $("confirm-text").textContent = `This ${old ? `uses your repository ${user.login}/${old}` : `creates the ${isPrivate() ? "private" : "public"} repository ${user.login}/${$("repo").value}`} ${plan.total ? `and adds ${plural(plan.total, "commit")} to your graph for ${when}` : `for ${when}`}.`
    + (erased.size ? ` It also permanently deletes the commits behind ${plural(erased.size, "earlier pixel")} by rewriting that repository's history.` : "");
  showYearWarning(plan.total ? C.yearWarning(range.year, user.joined) : "");
  $("confirm").returnValue = "no";
  $("confirm").showModal();
};
$("confirm").onclose = async () => {
  if ($("confirm").returnValue !== "yes") return;
  if (!local) return openIssue();
  publishing = true;
  const old = $("target").value, name = old || $("repo").value, sent = plan.days, gone = [...erased], hidden = isPrivate();
  $("go").textContent = "Publishing…";
  result(gone.length ? "Erasing takes about a minute. Keep this page open." : "");
  render();
  try {
    const done = await api("publish", { method: "POST", body: JSON.stringify({
      login: user.login, repo: name, existing: Boolean(old), private: hidden, days: sent, erase: gone,
    }) });
    // Count the new commits right away, before GitHub does, so publishing twice can't double them.
    const entry = repos.find((r) => r.name === old) || { name, private: hidden, days: {} };
    for (const d of gone) { existing[d] = Math.max(0, (existing[d] || 0) - entry.days[d]); delete entry.days[d]; }
    for (const [d, n] of sent) { entry.days[d] = (entry.days[d] || 0) + n; existing[d] = (existing[d] || 0) + n; }
    setRepos(old ? repos : [entry, ...repos], name);
    // The drawing now lives in the repository, so show it from there.
    art = C.emptyArt(WIDE);
    for (const [d] of sent) delete noise[d];
    undo = [];
    redo = [];
    save();
    const q = range.year ? `?tab=overview&from=${range.year}-01-01&to=${range.year}-12-31` : "";
    result(["Published. ", link("See it on your profile", `https://github.com/${done.login}${q}`), " or ", link("open the repository", done.url), gone.length && !done.recounted ? ". GitHub couldn’t be asked to recount your graph, so erased pixels may stay on it." : gone.length ? ". GitHub is recounting your graph, so the drawing can disappear for a few minutes." : ". Your graph can take a few minutes to update."]);
  } catch (err) { result(err.message, true); }
  publishing = false;
  $("go").textContent = "Publish to GitHub";
  render();
};
$("script").onclick = async () => {
  try {
    const repo = C.checkRepoName($("repo").value);
    const days = C.checkDays(plan.days);
    let who = user;
    if (!who) {
      const login = C.checkLogin($("login").value.trim());
      const res = await fetch(`https://api.github.com/users/${login}`).catch(() => { throw new Error("Couldn't reach GitHub to look up that username."); });
      if (res.status === 404) throw new Error(`There's no GitHub user called ${login}.`);
      if (!res.ok) throw new Error("GitHub is limiting lookups right now. Try again in an hour.");
      const u = await res.json();
      who = { login: u.login, id: u.id, joined: Number(u.created_at?.slice(0, 4)) || null };
    }
    download(`${repo}.sh`, C.shellScript(days, who, repo, isPrivate(), C.readmeFor(days)));
    const warning = C.yearWarning(range.year, who.joined);
    result(`${warning ? `${warning} ` : ""}Downloaded. Open a terminal in your downloads folder and run: sh ${repo}.sh`);
  } catch (err) { result(err.message, true); }
};

/* ---------- Hosted page: the visitor's own repository does the painting ---------- */
function hostedTarget() {
  const login = C.checkLogin($("login").value.trim()), repo = C.checkRepoName($("repo").value.trim());
  store.set("login", login);
  store.set("repo", repo);
  return { login, repo };
}
/** The year an account was created, or null if GitHub won't say. */
const joinYears = new Map();
function joinYear(login) {
  const key = login.toLowerCase();
  if (!joinYears.has(key)) joinYears.set(key, fetch(`https://api.github.com/users/${login}`, { signal: AbortSignal.timeout(4000) })
    .then((r) => (r.ok ? r.json() : {})).then((u) => Number(u.created_at?.slice(0, 4)) || null)
    .catch(() => null).then((y) => { if (!y) joinYears.delete(key); return y; }));
  return joinYears.get(key);
}
// Look it up early: browsers may block the new tab if sending has to wait for the answer.
$("login").addEventListener("change", () => {
  if (!local) try { joinYear(C.checkLogin($("login").value.trim())); } catch { /* Sending explains what's wrong. */ }
});
let issueUrl = "";
async function send() {
  try {
    const { login, repo } = hostedTarget();
    C.checkDays(plan.days);
    const choice = document.querySelector("[name=strength]:checked").value;
    const code = C.encodeJob({ range, art, scattered: Object.fromEntries(noiseDays()), strength: choice === "custom" ? customBusiest() : choice });
    const url = `https://github.com/${login}/${repo}/issues/new?${new URLSearchParams({
      title: `Paint ${range.year || "the last 12 months"}`,
      body: `Create this issue to paint the drawing. Leave the code below as it is.\n\n\`\`\`\n${code}\n\`\`\``,
    })}`;
    if (url.length > 7500) throw new Error("This drawing is too detailed to send. Use fewer days of random activity, or download the script.");
    issueUrl = url;
    const past = range.year && range.year < new Date().getUTCFullYear();
    const warning = past ? C.yearWarning(range.year, await joinYear(login)) : "";
    if (!warning) return openIssue();
    showYearWarning(warning);
    $("confirm-title").textContent = `Paint ${range.year}?`;
    $("confirm-text").textContent = "To avoid this, choose a year since you joined.";
    $("confirm-undo").textContent = "";
    $("confirm-yes").textContent = "Send to GitHub";
    $("confirm").returnValue = "no";
    $("confirm").showModal();
  } catch (e) { result(e.message, true); }
}
function openIssue() {
  window.open(issueUrl, "_blank", "noopener");
  result(["One step left: in the GitHub tab, press the green Create button. Your graph updates in a few minutes. ",
    link("Open the tab again", issueUrl), ". If GitHub shows a “page not found” error, do step 2 first and check your username and repository name."]);
}
$("load").onclick = async () => {
  try {
    const { login, repo } = hostedTarget();
    result("Loading…");
    const res = await fetch(`https://raw.githubusercontent.com/${login}/${repo}/main/graph-painter.json`, { cache: "no-store" })
      .catch(() => { throw new Error("Couldn't reach GitHub. Try again."); });
    if (res.status === 404) throw new Error(`No earlier drawing found in ${login}/${repo}. Check both names. A drawing you just sent can take five minutes to show up.`);
    if (!res.ok) throw new Error("GitHub couldn't load the drawing. Try again later.");
    const { days } = await res.json().catch(() => ({}));
    if (!days || !Object.entries(days).every(([d, n]) => /^\d{4}-\d\d-\d\d$/.test(d) && Number.isInteger(n) && n > 0)) throw new Error("The saved drawing in that repository is damaged.");
    setRepos([{ name: repo, private: false, days }]);
    const years = [...new Set(Object.keys(days).map((d) => d.slice(0, 4)))].sort();
    result(`Loaded. This repository has drawings in ${years.join(", ") || "no years yet"}.`);
  } catch (e) { result(e.message, true); }
};
if (!local) for (const id of ["login", "repo"]) $(id).addEventListener("input", () => {
  setCreate();
  if (repos.length) setRepos([]);
});
const setCreate = () => document.querySelectorAll(".create").forEach((a) => { a.href = createLink(); });
const createLink = () => `https://github.com/new?${new URLSearchParams({
  template_owner: C.TEMPLATE.owner, template_name: C.TEMPLATE.name, name: $("repo").value.trim() || "my-graph-art", visibility: "public",
})}`;
function restoreErased() {
  if (!local) return;
  try {
    const last = JSON.parse(store.get("erased"));
    if (last.repo && last.repo === $("target").value && last.year === range.year) {
      erased = new Set(last.days.filter((d) => target().days[d]));
      render();
    }
  } catch { /* Nothing saved. */ }
}

async function start() {
  if (!local) {
    $("login-field").hidden = $("busiest-field").hidden = false;
    $("hosted").hidden = $("steps").hidden = false;
    $("vis-field").hidden = true;
    $("go").textContent = "Send to GitHub";
    $("login").value = store.get("login") || "";
    $("repo").value = store.get("repo") || $("repo").value;
    $("repo-field").firstChild.textContent = "Art repository name ";
    setCreate();
    $("setup").hidden = false;
    $("setup").textContent = "Your drawing is painted by a repository on your own account. This site never signs in to GitHub or sees your password. Final commit counts can differ from the preview, because GitHub checks your real contributions when it paints.";
  }
  loadYear();
  if (!local) return;
  $("account").textContent = "Checking GitHub sign-in";
  let s;
  try { s = await api("status"); } catch (e) { $("account").textContent = ""; return result(e.message, true); }
  user = s.user;
  $("account").textContent = user ? `Signed in as ${user.login}` : "Not signed in to GitHub";
  const problem = !s.git ? "To publish, install git, then reload this page."
    : !s.gh ? "To publish from here, install the GitHub CLI from cli.github.com and run “gh auth login”, then reload. Or download the script."
    : !user ? "To publish from here, run “gh auth login” in a terminal, then reload. Or download the script." : "";
  $("setup").textContent = problem;
  $("setup").hidden = !problem;
  $("login-field").hidden = Boolean(user);
  if (user) {
    $("account").textContent = `Signed in as ${user.login}. Looking for earlier drawings`;
    try { setRepos((await api("repos")).repos); } catch (e) { result(e.message, true); }
    $("account").textContent = `Signed in as ${user.login}`;
  }
  loadYear();
  restoreErased();
}
start();
