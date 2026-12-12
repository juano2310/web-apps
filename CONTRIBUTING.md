# Contributing

Thanks for helping out. Bug reports, fixes to existing apps and new apps are
all welcome.

## What belongs here

An app fits this collection when it:

- **Runs entirely in the browser.** Files the user opens are processed in the
  tab and are never sent anywhere. No backend, no accounts.
- **Is static.** The folder is served as is. If part of it is generated (a
  bundled library, for instance), commit the output and explain in the app's
  README how to rebuild it.
- **Lives in one folder.** Everything sits under `apps/<name>/` and is loaded
  by relative path, so the folder works from any subpath or on its own.
- **Has no tracking.** No analytics, ads or third-party scripts beyond what the
  app needs. List any outside request it makes (web fonts, for example) in its
  README.
- **Carries a compatible licence.** MIT by default. Another open-source licence
  is fine if the app's README says so and the folder includes the licence
  text. Bundled third-party code keeps its copyright notices.

## Adding an app

1. Create `apps/<name>/` with a lowercase, dash-separated name. The name
   becomes the URL: `https://juano2310.github.io/web-apps/apps/<name>/`.
2. Add `index.html` and a `README.md` that covers what the app does, how to
   use it, its licence and any third-party code.
3. Add a card to the root `index.html`. Copy an existing `<li class="app">`,
   newest first, and change the folder name, text, licence and `data-accent`
   (`sky`, `copper`, `moss`, `plum` or `rose`).
4. Add a row to the table in the root `README.md`.
5. Generate the preview images (needs Node 22+ and Chrome, Chromium or Edge):

   ```sh
   node scripts/screenshot.mjs <name>
   ```

   It opens the app in light and dark mode and saves
   `preview-light.webp` and `preview-dark.webp` in its folder. If the app
   shows a sample on load, the previews will too.
6. Check everything is in place:

   ```sh
   node scripts/check.mjs
   ```

7. Open a pull request. The same check runs there automatically.

## Changing an existing app

Keep changes focused on one app per pull request. If the change is visible on
the landing page, regenerate that app's previews. Before opening the pull
request, try the app in at least one Chromium-based browser and Firefox or
Safari, in both light and dark mode, and at a phone-sized width.

## Running locally

```sh
python -m http.server 8080
```

Open <http://localhost:8080/>. Use a server rather than opening the files from
disk, because browsers block web workers on `file://` pages.

## Reporting a bug

Open an issue and include which app, the browser and version, what you did and
what happened. If it depends on a particular file, attach it if you can share
it; otherwise describe it (size, format, where it came from).
