#!/bin/sh
# A bemutató a dist/demo/ mappába: csupa mozdulatlan fájl, amelyet bármelyik webszerver (a GitHub Pages is) kiad.
# A szerver helyén a segédprogram fut a böngészőben, egy memóriában lévő lemezzel (demo/, helper/demo_js.go). Csak Go kell hozzá.
set -e
cd "$(dirname "$0")/.."
out=dist/demo
rm -rf "$out" && mkdir -p "$out"
cp -r commander/js commander/fonts commander/pdf commander/style.css LICENSE "$out/"
cp demo/disk.js demo/server.js "$out/"
cp "$(cd helper && go env GOROOT)/lib/wasm/wasm_exec.js" "$out/"
(cd helper && GOOS=js GOARCH=wasm go build -buildvcs=false -trimpath -ldflags "-s -w" -o ../dist/server.wasm .)
gzip -9nc dist/server.wasm > "$out/server.wasm.gz" && rm dist/server.wasm
mkdir -p demo/disk/tmp demo/disk/var/lib/commander # az üres mappákat a git nem őrzi meg
tar -C demo/disk --owner=0 --group=0 --format=ustar -cf - . | gzip -9n > "$out/disk.tar.gz"
# Az oldal semmi máshoz nem fér hozzá, csak a saját fájljaihoz: se más címhez, se a látogató gépéhez.
policy="default-src 'none'; script-src 'self' 'wasm-unsafe-eval'; connect-src 'self'; img-src 'self' blob: data:; media-src blob:; font-src 'self' data:; style-src 'self' 'unsafe-inline'; worker-src 'self'; base-uri 'none'; form-action 'none'"
sed -e "s|<meta charset=\"UTF-8\">|&\n  <meta http-equiv=\"Content-Security-Policy\" content=\"$policy\">\n  <meta name=\"referrer\" content=\"no-referrer\">|" \
  -e "s|</title>| - demo</title>|" \
  -e 's|<script type="module"|<p id="loading" style="position:fixed;left:1em;top:0;color:#5ff;font:16px monospace">Loading the demo (6 MB)...</p>\n  <script src="disk.js"></script>\n  <script src="wasm_exec.js"></script>\n  <script src="server.js"></script>\n  &|' \
  commander/index.html > "$out/index.html"
grep -q Content-Security-Policy "$out/index.html" && grep -q server.js "$out/index.html"
du -sh "$out"
