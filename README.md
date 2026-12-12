# web-apps

Small, open-source tools that run entirely in your browser. Each app is a
single static page: the files you open are processed in the tab and never
uploaded. No server, no account, nothing to install.

**Live site: https://juano2310.github.io/web-apps/**

## Apps

| App | What it does | Licence |
| --- | --- | --- |
| [Mesh STEP Forge](apps/mesh-step-forge/) ([open](https://juano2310.github.io/web-apps/apps/mesh-step-forge/)) | Turns STL meshes into STEP solids you can edit in CAD, with real planar faces, holes, cylinders and cones. | MIT |
| [SVG 1.1 Vectorizer](apps/svg-vectorizer/) ([open](https://juano2310.github.io/web-apps/apps/svg-vectorizer/)) | Traces a JPEG or PNG into clean, filled SVG 1.1 shapes. | GPL-2.0 |

## Run locally

Any static file server works. From the repository root:

```sh
python -m http.server 8080
```

Then open <http://localhost:8080/>. Some apps start web workers, which
browsers refuse on pages opened straight from disk (`file://`), so use a
server rather than double-clicking the HTML.

## Repository layout

```text
index.html               landing page
404.html                 page GitHub Pages shows for unknown addresses
assets/                  landing page styles, icon and social image
apps/<name>/             one self-contained app per folder
  index.html             the app
  README.md              what it does, how it works, licence and notices
  preview-light.webp     screenshots used on the landing page
  preview-dark.webp
scripts/check.mjs        checks every app is complete and linked (runs in CI)
scripts/screenshot.mjs   regenerates the preview images
.github/workflows/       runs the checks and deploys to GitHub Pages
```

Each app folder stands on its own: it loads its files by relative path, so it
can be copied out and hosted anywhere.

## Adding an app

1. Put the app in `apps/<name>/` with an `index.html` and a `README.md`.
2. Add a card to `index.html` and a row to the table above.
3. Generate its previews: `node scripts/screenshot.mjs <name>`.
4. Run `node scripts/check.mjs` and open a pull request.

[CONTRIBUTING.md](CONTRIBUTING.md) has the details and the ground rules.

## Deployment

Every push to `main` runs [`.github/workflows/pages.yml`](.github/workflows/pages.yml),
which runs the checks and publishes `index.html`, `404.html`, `assets/` and
`apps/` to GitHub Pages. Pull requests run the checks only.

One-time setup: in the repository's **Settings → Pages**, set **Source** to
**GitHub Actions**.

If the site moves to a custom domain, update the canonical and `og:` URLs in
`index.html` and the `<base>` in `404.html`.

## Licence

[MIT](LICENSE), except where an app's folder says otherwise.
[`apps/svg-vectorizer`](apps/svg-vectorizer/) bundles Potrace and is licensed
under the GNU General Public License, version 2. Each app's README lists its
licence and any third-party code it includes.
