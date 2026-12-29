import { spawn } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.dirname(fileURLToPath(import.meta.url));
process.chdir(root);

const { attachApi } = await import("./server/api.ts");

const www = path.resolve(root, "www");
const port = 17373;

const types = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".ico": "image/x-icon",
};

function serveStatic(req, res) {
  const url = new URL(req.url ?? "/", "http://127.0.0.1");
  const rel = decodeURIComponent(url.pathname).replace(/^\/+/, "") || "index.html";
  const file = path.resolve(www, rel);
  if (file !== www && !file.startsWith(www + path.sep)) {
    res.statusCode = 403;
    res.end("forbidden");
    return;
  }
  if (!fs.existsSync(file) || !fs.statSync(file).isFile()) {
    res.statusCode = 404;
    res.end("not found");
    return;
  }
  res.statusCode = 200;
  res.setHeader("content-type", types[path.extname(file)] || "application/octet-stream");
  fs.createReadStream(file).pipe(res);
}

function openBrowser(url) {
  if (process.env.VERGE_NO_OPEN === "1") return;
  spawn("cmd", ["/c", "start", "", url], { detached: true, stdio: "ignore", windowsHide: true }).unref();
}

const server = http.createServer((req, res) => {
  attachApi(req, res, () => serveStatic(req, res));
});

server.on("error", (error) => {
  if (error && error.code === "EADDRINUSE") {
    const url = `http://127.0.0.1:${port}/`;
    console.log("The game is already open. Opening the browser again.");
    openBrowser(url);
    process.exit(0);
  }
  console.error(error);
  process.exit(1);
});

server.listen(port, "127.0.0.1", () => {
  const url = `http://127.0.0.1:${port}/`;
  console.log(`ai-self-growing-rpg-world is open: ${url}`);
  console.log("Close this window to quit.");
  console.log("The save is written beside this folder as data\\game.sqlite.");
  openBrowser(url);
});
