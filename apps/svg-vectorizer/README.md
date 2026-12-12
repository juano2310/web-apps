# SVG 1.1 Vectorizer

Traces a JPEG or PNG into filled SVG 1.1 shapes, entirely in the browser.
No image is uploaded and there is no server-side code.

**Open it: https://juano2310.github.io/web-apps/apps/svg-vectorizer/**

## Deploy

This is a static site with no build step. Copy the folder to any web server
or static host and serve it as is.

    index.html          the page
    pipe.js             tracing pipeline (colour selection, cleanup, SVG output)
    potrace.bundle.js   Potrace curve fitting, bundled for the browser
    worker.js           runs the pipeline off the main thread

Keep the four files in the same folder; they load each other by relative path,
so the site also works from a subdirectory.

Quick local test:

    python3 -m http.server 8080
    # open http://localhost:8080/

nginx example:

    location /vectorizer/ {
        alias /var/www/svg-vectorizer/;
        index index.html;
    }

Notes:

- Serve over HTTP or HTTPS. Opened straight from disk (file://) the worker
  cannot start; the page then traces on the main thread, which still works
  but freezes the tab while it runs.
- `.js` files must be served as JavaScript (`text/javascript`). Every common
  server does this by default.
- The only outside request is to Google Fonts for IBM Plex. If that is
  blocked, the page falls back to system fonts.
- If you set a Content-Security-Policy, allow `script-src 'self' 'unsafe-inline'`,
  `worker-src 'self'`, `img-src 'self' blob: data:`, and
  `style-src 'self' 'unsafe-inline' https://fonts.googleapis.com` with
  `font-src https://fonts.gstatic.com`.

## Licence

`potrace.bundle.js` is built from the `potrace` npm package, version 2.1.8
(https://github.com/tooolbox/node-potrace), a JavaScript port of Potrace by
Peter Selinger. It is licensed under the GNU General Public License,
version 2; the text is in `LICENSE-potrace.txt`. Because the page links that
code, distributing this site means meeting the GPL-2.0 terms for the whole
work, including making the source available. Everything here is unminified
source except the bundle, which can be rebuilt from the npm package with:

    echo "module.exports={};" > stub.js
    echo "module.exports={Potrace:require('potrace/lib/Potrace'),Bitmap:require('potrace/lib/types/Bitmap')};" > entry.js
    npx esbuild entry.js --bundle --format=iife --global-name=PotraceLib \
        --alias:jimp=./stub.js --platform=browser --minify --outfile=potrace.bundle.js
