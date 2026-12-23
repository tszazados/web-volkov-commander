#!/bin/sh
# A segédprogramba fordított könyvtárak licencei a helper/licenses.txt fájlba; új könyvtár után kell futtatni.
set -e
cd "$(dirname "$0")/../helper"
out=licenses.txt
{
  echo "tszazados' web commander"
  echo "https://github.com/tszazados/web-volkov-commander"
  echo
  cat ../LICENSE
  echo
  echo "The program contains the following libraries."
} > $out.new
show() { # név, mappa
  found=
  for file in "$2"/LICENSE* "$2"/COPYING* "$2"/NOTICE*; do
    [ -f "$file" ] || continue
    found=1
    printf '\n------------------------------------------------------------ %s\n\n' "$1"
    cat "$file"
  done
  [ -n "$found" ] || { echo "No license file: $1 ($2)" >&2; exit 1; }
}
golang="$(go env GOROOT)"
[ -f "$golang/LICENSE" ] || golang=/usr/share/licenses/golang # a Fedora csomagja ide teszi
show "The Go standard library" "$golang" >> $out.new
modules=$(for system in windows linux; do
  GOOS=$system CGO_ENABLED=0 go list -buildvcs=false -deps -f '{{with .Module}}{{if not .Main}}{{.Path}} {{.Version}}|{{.Dir}}{{end}}{{end}}' .
done | sort -u)
echo "$modules" | while IFS='|' read -r module dir; do
  [ -z "$module" ] || show "$module" "$dir"
done >> $out.new
mv -f $out.new $out
