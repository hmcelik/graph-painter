import { randomBytes, timingSafeEqual } from "node:crypto";
import { readFile } from "node:fs/promises";
import http from "node:http";
import * as github from "./github.js";

const FILES = {
  "/": ["index.html", "text/html"], "/index.html": ["index.html", "text/html"],
  "/style.css": ["style.css", "text/css"], "/app.js": ["app.js", "text/javascript"],
  "/core.js": ["core.js", "text/javascript"], "/sprites.js": ["sprites.js", "text/javascript"],
};
const CSP = "default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self' blob: data:; connect-src 'self' https://api.github.com; form-action 'none'; base-uri 'none'; frame-ancestors 'none'";

async function readJSON(req) {
  let size = 0;
  const chunks = [];
  for await (const c of req) {
    size += c.length;
    if (size > 200000) throw new github.UserError("Request too large.");
    chunks.push(c);
  }
  try { return JSON.parse(Buffer.concat(chunks).toString()); } catch { throw new github.UserError("Invalid request."); }
}

export function createServer(api = github) {
  const token = randomBytes(24).toString("hex");
  let publishing = false;
  const server = http.createServer(async (req, res) => {
    const send = (code, body, type = "application/json") => {
      res.writeHead(code, {
        "Content-Type": `${type}; charset=utf-8`, "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff",
        "Referrer-Policy": "no-referrer", "Content-Security-Policy": CSP,
      });
      res.end(type === "application/json" ? JSON.stringify(body) : body);
    };
    try {
      // The Host check stops DNS rebinding; the token stops other sites from calling the API.
      const { port } = server.address();
      if (![`127.0.0.1:${port}`, `localhost:${port}`].includes(req.headers.host)) return send(403, { error: "Forbidden" });
      const url = new URL(req.url, "http://localhost");
      if (!url.pathname.startsWith("/api/")) {
        const file = Object.hasOwn(FILES, url.pathname) && FILES[url.pathname];
        if (!file || req.method !== "GET") return send(404, { error: "Not found" });
        let body = await readFile(new URL(`../web/${file[0]}`, import.meta.url), "utf8");
        if (file[0] === "index.html") body = body.replace('name="local-token" content=""', `name="local-token" content="${token}"`);
        return send(200, body, file[1]);
      }
      const given = Buffer.from(String(req.headers["x-token"] || ""));
      if (given.length !== token.length || !timingSafeEqual(given, Buffer.from(token))) return send(403, { error: "Reload the page and try again." });
      const route = `${req.method} ${url.pathname}`;
      if (route === "GET /api/status") return send(200, await api.status());
      if (route === "GET /api/repos") return send(200, await api.artRepos());
      if (route === "GET /api/contributions") return send(200, await api.contributions(url.searchParams.get("from"), url.searchParams.get("to")));
      if (route === "POST /api/publish") {
        if (publishing) return send(409, { error: "Already publishing. Wait for it to finish." });
        publishing = true;
        try { return send(200, await api.publish(await readJSON(req))); } finally { publishing = false; }
      }
      return send(404, { error: "Not found" });
    } catch (e) {
      if (e instanceof github.UserError) return send(400, { error: e.message });
      console.error(e);
      return send(500, { error: "Something failed. The terminal running Graph Painter has the details." });
    }
  });
  return server;
}
