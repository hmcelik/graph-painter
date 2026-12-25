#!/usr/bin/env node
import { spawn } from "node:child_process";
import { parseArgs } from "node:util";
import { createServer } from "../src/server.js";

const help = `Graph Painter: draw on your GitHub contribution graph.

  graph-painter [--port 4747] [--no-open]

  --port <n>   Port to use (default 4747)
  --no-open    Don't open the browser
  --help       Show this help`;

let values;
try {
  ({ values } = parseArgs({ options: { port: { type: "string", default: process.env.PORT || "4747" }, "no-open": { type: "boolean" }, help: { type: "boolean", short: "h" } } }));
} catch (e) {
  console.error(`${e.message}\n\n${help}`);
  process.exit(1);
}
if (values.help) { console.log(help); process.exit(0); }
const port = Number(values.port);
if (!Number.isInteger(port) || port < 0 || port > 65535) { console.error("--port must be a number from 0 to 65535."); process.exit(1); }

const server = createServer();
server.on("error", (e) => {
  console.error(e.code === "EADDRINUSE" ? `Port ${port} is in use. Try --port ${port + 1}.` : e.message);
  process.exit(1);
});
server.listen(port, "127.0.0.1", () => {
  const url = `http://localhost:${server.address().port}`;
  console.log(`Graph Painter is running at ${url}\nPress Ctrl+C to stop.`);
  if (values["no-open"]) return;
  const [cmd, args] = { darwin: ["open", [url]], win32: ["cmd", ["/c", "start", "", url]] }[process.platform] || ["xdg-open", [url]];
  spawn(cmd, args, { stdio: "ignore", detached: true }).on("error", () => {}).unref();
});
