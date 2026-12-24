#!/bin/sh
# helper/dist/update.txt: a segédprogram frissítésének aláírt jegyzéke. UPDATE_KEY: a titkos kulcs (PEM) fájlja.
# Ezt ellenőrzi a futó segédprogram (helper/update.go), mielőtt elfogadná az új változatot.
set -e
cd "$(dirname "$0")/../helper/dist"
{
  echo "tszazados-web-commander-helper $(cat version.txt)"
  for pair in windows/amd64:web-volkov-commander-helper-windows-amd64.exe windows/arm64:web-volkov-commander-helper-windows-arm64.exe \
    linux/amd64:server-linux-amd64 linux/arm64:server-linux-arm64; do
    echo "${pair%%:*} $(sha256sum "${pair#*:}" | cut -d' ' -f1) ${pair#*:}"
  done
} > update.txt
openssl pkeyutl -sign -rawin -inkey "$UPDATE_KEY" -in update.txt -out update.sig
openssl pkeyutl -verify -rawin -pubin -inkey ../update.pub -in update.txt -sigfile update.sig
echo "signature $(base64 -w0 update.sig)" >> update.txt
rm update.sig
