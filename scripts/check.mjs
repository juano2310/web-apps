#!/usr/bin/env node
// Checks that every app is complete and linked, and that the landing page has
// no broken local links. Runs in CI on every push and pull request.
//
//   node scripts/check.mjs

import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = resolve(fileURLToPath(new URL("..", import.meta.url)));
const read = (p) => readFileSync(join(ROOT, p), "utf8");
const errors = [];

const apps = readdirSync(join(ROOT, "apps")).filter((d) => statSync(join(ROOT, "apps", d)).isDirectory());
const landing = read("index.html");
const readme = read("README.md");

for (const slug of apps) {
  if (!/^[a-z0-9]+(-[a-z0-9]+)*$/.test(slug)) errors.push(`apps/${slug}: folder name must be lowercase-with-dashes`);
  for (const file of ["index.html", "README.md", "preview-light.webp", "preview-dark.webp"]) {
    if (!existsSync(join(ROOT, "apps", slug, file))) errors.push(`apps/${slug}: missing ${file}`);
  }
  if (!landing.includes(`href="apps/${slug}/"`)) errors.push(`apps/${slug}: no card in index.html`);
  if (!readme.includes(`(apps/${slug}/)`)) errors.push(`apps/${slug}: not listed in README.md`);
}

// Every local href/src on the landing pages must point at a real file.
// (404.html sets <base href="/web-apps/">, so its links also resolve from the root.)
for (const page of ["index.html", "404.html"]) {
  const html = read(page);
  for (const [, url] of html.matchAll(/\b(?:href|src|srcset)="([^"]+)"/g)) {
    if (/^(?:[a-z]+:|\/\/|#|\/)/i.test(url)) continue;
    const path = join(ROOT, url.split(/[?#]/)[0]);
    const target = existsSync(path) && statSync(path).isDirectory() ? join(path, "index.html") : path;
    if (!existsSync(target)) errors.push(`${page}: broken link ${url}`);
  }
}

if (errors.length) {
  console.error(errors.map((e) => `✗ ${e}`).join("\n"));
  process.exit(1);
}
console.log(`✓ ${apps.length} apps, landing page links OK`);
