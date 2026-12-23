#!/bin/sh
# Starts the helper built for this machine.
cd "$(dirname "$0")" || exit 1
case "$(uname -s)-$(uname -m)" in
  Linux-x86_64 | Linux-amd64) program=./web-volkov-commander-helper-linux-amd64 ;;
  Linux-aarch64 | Linux-arm64) program=./web-volkov-commander-helper-linux-arm64 ;;
  *) program= ;;
esac
if [ -n "$program" ] && [ -x "$program" ]; then
  exec "$program" "$@"
fi
echo "There is no ready-made helper for this machine ($(uname -s) $(uname -m))." >&2
echo "Get the source of tszazados' web commander from GitHub, and build it with Go:" >&2
echo "  cd helper && go build -o web-volkov-commander-helper . && ./web-volkov-commander-helper" >&2
exit 1
