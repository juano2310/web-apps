#!/usr/bin/env node
// Regenerates the preview images used on the landing page.
//
//   node scripts/screenshot.mjs                    every app, plus the social card
//   node scripts/screenshot.mjs svg-vectorizer     one app
//   node scripts/screenshot.mjs --og               only the social card
//
// For each app it writes apps/<slug>/preview-light.webp and preview-dark.webp.
// The social card is written to assets/og.jpg.
//
// Needs Node 22+ and a local Chrome, Chromium or Edge. Set CHROME_PATH if the
// browser is not in a standard location. Nothing is installed; the script
// serves the repo itself and talks to the browser over the DevTools protocol.

import { spawn } from "node:child_process";
import { createServer } from "node:http";
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { extname, join, normalize, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = resolve(fileURLToPath(new URL("..", import.meta.url)));
const VIEWPORT = { width: 1440, height: 900 };
const PREVIEW_WIDTH = 1200;
const SETTLE_MS = 5000; // time for an app to finish its own sample after load

const args = process.argv.slice(2);
const ogOnly = args.includes("--og");
const requested = args.filter((a) => !a.startsWith("--"));
const allApps = readdirSync(join(ROOT, "apps")).filter((d) => existsSync(join(ROOT, "apps", d, "index.html")));
const apps = ogOnly ? [] : requested.length ? requested : allApps;
for (const slug of apps) {
  if (!allApps.includes(slug)) fail(`No app at apps/${slug}/index.html`);
}

const MIME = {
  ".html": "text/html; charset=utf-8", ".js": "text/javascript; charset=utf-8", ".mjs": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8", ".json": "application/json", ".svg": "image/svg+xml", ".png": "image/png",
  ".jpg": "image/jpeg", ".webp": "image/webp", ".ico": "image/x-icon", ".txt": "text/plain; charset=utf-8",
  ".md": "text/plain; charset=utf-8", ".woff2": "font/woff2", ".stl": "model/stl", ".wasm": "application/wasm",
};

function serve() {
  const server = createServer((req, res) => {
    let path = decodeURIComponent(new URL(req.url, "http://x").pathname);
    let file = normalize(join(ROOT, path));
    if (file !== ROOT && !file.startsWith(ROOT + sep)) return res.writeHead(403).end();
    if (existsSync(file) && statSync(file).isDirectory()) file = join(file, "index.html");
    if (!existsSync(file)) return res.writeHead(404).end();
    res.writeHead(200, { "content-type": MIME[extname(file)] ?? "application/octet-stream" });
    res.end(readFileSync(file));
  });
  return new Promise((ok) => server.listen(0, "127.0.0.1", () => ok(server)));
}

function findChrome() {
  const candidates = [
    process.env.CHROME_PATH,
    "C:/Program Files/Google/Chrome/Application/chrome.exe",
    "C:/Program Files (x86)/Google/Chrome/Application/chrome.exe",
    "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe",
    "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
    "/Applications/Chromium.app/Contents/MacOS/Chromium",
    "/usr/bin/google-chrome", "/usr/bin/google-chrome-stable", "/usr/bin/chromium", "/usr/bin/chromium-browser",
  ];
  return candidates.find((p) => p && existsSync(p)) ?? fail("Chrome not found. Set CHROME_PATH.");
}

async function launch() {
  const profile = mkdtempSync(join(tmpdir(), "webapps-shot-"));
  const proc = spawn(findChrome(), [
    "--headless=new", "--remote-debugging-port=0", `--user-data-dir=${profile}`,
    "--no-first-run", "--no-default-browser-check", "--hide-scrollbars", "--disable-extensions", "about:blank",
  ], { stdio: "ignore" });
  const portFile = join(profile, "DevToolsActivePort");
  for (let i = 0; i < 100 && !existsSync(portFile); i++) await sleep(100);
  if (!existsSync(portFile)) fail("Chrome did not start.");
  const [port, path] = readFileSync(portFile, "utf8").trim().split("\n");
  const ws = new WebSocket(`ws://127.0.0.1:${port}${path}`);
  await new Promise((ok, err) => { ws.onopen = ok; ws.onerror = err; });

  let nextId = 0;
  const pending = new Map();
  const listeners = new Set();
  ws.onmessage = ({ data }) => {
    const msg = JSON.parse(data);
    if (msg.id && pending.has(msg.id)) {
      const { ok, err } = pending.get(msg.id);
      pending.delete(msg.id);
      msg.error ? err(new Error(msg.error.message)) : ok(msg.result);
    } else for (const fn of listeners) fn(msg);
  };
  const send = (method, params = {}, sessionId) => new Promise((ok, err) => {
    const id = ++nextId;
    pending.set(id, { ok, err });
    ws.send(JSON.stringify({ id, method, params, sessionId }));
  });
  const once = (method, sessionId) => new Promise((ok) => {
    const fn = (msg) => { if (msg.method === method && msg.sessionId === sessionId) { listeners.delete(fn); ok(msg.params); } };
    listeners.add(fn);
  });
  const close = () => {
    ws.close();
    proc.kill();
    setTimeout(() => rmSync(profile, { recursive: true, force: true }), 500);
  };
  return { send, once, close };
}

async function capture(browser, url, { width, height, scheme, format, quality, outWidth }) {
  const { targetId } = await browser.send("Target.createTarget", { url: "about:blank" });
  const { sessionId } = await browser.send("Target.attachToTarget", { targetId, flatten: true });
  const s = (method, params) => browser.send(method, params, sessionId);
  await s("Page.enable");
  await s("Emulation.setDeviceMetricsOverride", { width, height, deviceScaleFactor: 1, mobile: false });
  await s("Emulation.setEmulatedMedia", { features: [{ name: "prefers-color-scheme", value: scheme }] });
  const loaded = browser.once("Page.loadEventFired", sessionId);
  await s("Page.navigate", { url });
  await loaded;
  await sleep(SETTLE_MS);
  const { data } = await s("Page.captureScreenshot", {
    format, quality, clip: { x: 0, y: 0, width, height, scale: outWidth / width },
  });
  await browser.send("Target.closeTarget", { targetId });
  return Buffer.from(data, "base64");
}

const sleep = (ms) => new Promise((ok) => setTimeout(ok, ms));
function fail(msg) { console.error(msg); process.exit(1); }

const server = await serve();
const base = `http://127.0.0.1:${server.address().port}`;
const browser = await launch();
try {
  for (const slug of apps) {
    for (const scheme of ["light", "dark"]) {
      const out = join(ROOT, "apps", slug, `preview-${scheme}.webp`);
      const img = await capture(browser, `${base}/apps/${slug}/`, {
        ...VIEWPORT, scheme, format: "webp", quality: 82, outWidth: PREVIEW_WIDTH,
      });
      writeFileSync(out, img);
      console.log(`apps/${slug}/preview-${scheme}.webp  ${(img.length / 1024).toFixed(0)} kB`);
    }
  }
  if (ogOnly || !requested.length) {
    const img = await capture(browser, `${base}/`, {
      width: 1200, height: 630, scheme: "light", format: "jpeg", quality: 88, outWidth: 1200,
    });
    writeFileSync(join(ROOT, "assets", "og.jpg"), img);
    console.log(`assets/og.jpg  ${(img.length / 1024).toFixed(0)} kB`);
  }
} finally {
  browser.close();
  server.close();
}
