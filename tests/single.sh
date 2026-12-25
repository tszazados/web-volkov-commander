#!/bin/sh
# Az egyfájlos változat (dist/commander.php) próbája: jelszó nélkül semmit sem ad, jelszóval működik.
set -e
cd "$(dirname "$0")/.."
[ -f dist/commander.php ] || { echo "Run php tools/pack.php first" >&2; exit 1; }
work=$(mktemp -d)
trap 'kill $server 2>/dev/null; rm -rf "$work"' EXIT
cp dist/commander.php "$work/"
port=${PORT:-8095}
url=http://127.0.0.1:$port
password='correct horse battery'
code() { curl -s --path-as-is -o /dev/null -w '%{http_code}' "$@"; }
expect() { # leírás várt kapott
  [ "$2" = "$3" ] || { echo "FAILED: $1: $3 instead of $2" >&2; exit 1; }
  echo "ok $1"
}
serve() { (cd "$work" && exec php -d opcache.enable_cli=0 -S 127.0.0.1:$port commander.php >/dev/null 2>&1) & server=$!; sleep 2; }

serve
expect "without a password set: the page" 503 "$(code $url/)"
expect "without a password set: the API" 503 "$(code -H 'X-Commander: 1' -d 'action=list&path=/' $url/api.php)"
kill $server; wait $server 2>/dev/null || true
if printf 'short\nshort\nn\n' | php "$work/commander.php" setup > /dev/null 2>&1; then
  echo "FAILED: it accepted a short password" >&2; exit 1
fi
echo "ok a short password is refused"
printf '%s\n%s\nn\n' "$password" "$password" | php "$work/commander.php" setup > /dev/null
serve
for path in api.php js/main.js helper/version.txt config.php ../api.php; do
  expect "logged out: $path" 401 "$(code -H 'X-Commander: 1' "$url/$path")"
done
expect "logged out: the phone's page" 200 "$(code $url/clip/)"
expect "an invented cookie" 401 "$(code -b "commander=9999999999-$(printf %064d 0)" $url/js/main.js)"
expect "an invented HTTP login" 401 "$(code -u admin:admin $url/js/main.js)"
expect "a wrong password" 403 "$(code -H "Origin: $url" -d password=wrong $url/)"
expect "a login from another page" 403 "$(code -H 'Origin: http://example.com' --data-urlencode "password=$password" $url/)"
expect "another host name without HTTPS" 403 "$(code -H 'Host: example.com' $url/)"
expect "the login" 303 "$(code -c "$work/jar" -H "Origin: $url" --data-urlencode "password=$password" $url/)"
expect "the page" 200 "$(code -b "$work/jar" $url/)"
curl -s -b "$work/jar" $url/js/main.js | cmp - commander/js/main.js && echo "ok a file from inside"
expect "the API without its header" 403 "$(code -b "$work/jar" -d 'action=list&path=/' $url/api.php)"
expect "the API" 200 "$(code -b "$work/jar" -H 'X-Commander: 1' -d 'action=list&path=/' $url/api.php)"
