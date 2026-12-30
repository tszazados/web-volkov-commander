#!/bin/sh
# A segédprogram összes változata a helper/dist/ mappába; csak Go kell hozzá. A pack.php innen veszi fel őket.
set -e
cd "$(dirname "$0")/../helper"
version="${VERSION:-$(git describe --tags --always --dirty 2>/dev/null || echo dev)}"
name=web-volkov-commander-helper
rm -rf dist && mkdir -p dist/linux
build() { # GOOS GOARCH kimenet
  gui=
  [ "$1" = windows ] && gui="-H windowsgui" # konzolablak nélkül
  CGO_ENABLED=0 GOOS=$1 GOARCH=$2 go build -buildvcs=false -trimpath -ldflags "-s -w $gui -X main.version=$version" -o "$3" .
}
build windows amd64 dist/$name-windows-amd64.exe
build windows arm64 dist/$name-windows-arm64.exe
build linux amd64 dist/linux/$name-linux-amd64
build linux arm64 dist/linux/$name-linux-arm64
cp start.sh dist/linux/ && chmod 755 dist/linux/*
# Ugyanez a program nyitja meg a tömörített fájlokat a szerveren is (commander/archive.php).
cp dist/linux/$name-linux-amd64 dist/server-linux-amd64
cp dist/linux/$name-linux-arm64 dist/server-linux-arm64
cp licenses.txt start.sh dist/ # a Commander ezekből és a két szerveres programból állítja össze a linuxos csomagot
cp licenses.txt dist/linux/
tar -C dist/linux --owner=0 --group=0 -czf dist/$name-linux.tar.gz .
rm -rf dist/linux
echo "$version" > dist/version.txt # ebből tudja a Commander, hogy van-e újabb a futónál
ls -l dist
