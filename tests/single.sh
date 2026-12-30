#!/bin/sh
# Az egyfájlos változat (dist/commander.php) próbája: jelszó nélkül semmit sem ad, jelszóval működik.
set -e
cd "$(dirname "$0")/.."
[ -f dist/commander.php ] || { echo "Run php tools/pack.php first" >&2; exit 1; }
top=$(mktemp -d) # a Commander saját mappája a weblap mellé kerül, tehát ide
trap 'chmod -R u+w "$top"; kill $server 2>/dev/null; rm -rf "$top"' EXIT
work=$top/site
files=$top/files
mkdir "$work" "$files"
cp dist/commander.php "$work/"
chmod 644 "$work/commander.php"
size=$(wc -c < "$work/commander.php")
port=${PORT:-8095}
url=http://127.0.0.1:$port
password='correct horse battery'
code() { curl -s --path-as-is -o /dev/null -w '%{http_code}' "$@"; }
api() { curl -s -b "$work/jar" -H 'X-Commander: 1' "$url/?f=api.php" "$@"; }
expect() { # leírás várt kapott
  [ "$2" = "$3" ] || { echo "FAILED: $1: $3 instead of $2" >&2; exit 1; }
  echo "ok $1"
}
contains() { # leírás szöveg kapott
  case "$3" in *"$2"*) echo "ok $1" ;; *) echo "FAILED: $1: no '$2' in: $3" >&2; exit 1 ;; esac
}
choose() { curl -s -H "Origin: $url" --data-urlencode "new=$1" --data-urlencode "again=$2" "$url/"; }
ready() { for _ in $(seq 100); do curl -s -o /dev/null $url/ && return; sleep .05; done; } # amint elindult a szerver
serve() { (cd "$work" && exec php -d opcache.revalidate_freq=0 -S 127.0.0.1:$port commander.php >/dev/null 2>&1) & server=$!; ready; }

# ---------------- Az első indítás
serve
contains "the first start asks for a password" 'name="again"' "$(curl -s $url/)"
for path in api.php js/main.js password config.php; do
  expect "without a password set: $path" 503 "$(code -H 'X-Commander: 1' -d 'action=list&path=/' "$url/?f=$path")"
done
contains "a short password is refused" 'must have 12 to 72' "$(choose short short)"
contains "two different passwords are refused" 'not the same' "$(choose "$password" "$password.")"
expect "a password from another page is refused" 403 "$(code -H 'Origin: http://example.com' --data-urlencode "new=$password" --data-urlencode "again=$password" $url/)"
expect "another host name without HTTPS" 403 "$(code -H 'Host: example.com' $url/)"

# Ha nem tudja magát írni, a jelszó fájlját adja oda; magától nem indul el. (A root bármit írhat, neki ezt nem lehet kipróbálni.)
if [ "$(id -u)" != 0 ]; then
  touch "$work/later"; chmod 444 "$work/commander.php"; chmod 555 "$work"
  # a saját fájlját a chmod után is írni tudja
  contains "a write-protected file of its own is made writable" 'Only its hash is kept' "$(curl -s $url/)"
  [ -w "$work/commander.php" ] || { echo "FAILED: it is still write-protected" >&2; exit 1; }
  chmod 755 "$work"
fi
sed "s/const FIRST_START = 30 \* 60;/const FIRST_START = 0;       /" "$work/commander.php" > "$work/late.php"
kill $server; wait $server 2>/dev/null || true
mv "$work/commander.php" "$work/good.php"; mv "$work/late.php" "$work/commander.php"
serve
contains "after half an hour it doesn't save a password" 'has been here for more than' "$(curl -s $url/)"
choose "$password" "$password" > "$work/file"
contains "but gives a file" "const LOGIN = '\$2y\$12" "$(cat "$work/file")"
expect "and still has no password" 503 "$(code "$url/?f=api.php")"
cp "$work/file" "$work/commander-login.php"
expect "with the file next to it: the login" 303 "$(code -H "Origin: $url" --data-urlencode "password=$password" $url/)"
expect "a request for the file shows nothing" 0 "$(php "$work/commander-login.php" | wc -c)"
rm "$work/commander-login.php"; mv "$work/good.php" "$work/commander.php"
expect "a password in the first half hour" 303 "$(code -c "$work/jar" -H "Origin: $url" --data-urlencode "new=$password" --data-urlencode "again=$password" $url/)"
expect "is written into the file, which keeps its length" "$size" "$(wc -c < "$work/commander.php")"
expect "others can't read the file" 600 "$(stat -c %a "$work/commander.php")"
expect "and nobody can choose another" 403 "$(code -H "Origin: $url" --data-urlencode "new=another password" --data-urlencode "again=another password" $url/)"
expect "the first browser is logged in" 200 "$(code -b "$work/jar" "$url/?f=js/main.js")"

# ---------------- Belépés
for path in api.php js/main.js helper/version.txt config.php password ../api.php; do
  expect "logged out: $path" 401 "$(code -H 'X-Commander: 1' "$url/?f=$path")"
done
expect "logged out: the phone's page" 200 "$(code "$url/?f=clip/")"
contains "the phone's mailbox" '"clip":1' "$(curl -s "$url/?f=clip/box.php?a=hello")"
contains "the phone's mailbox, with the older address" '"clip":1' "$(curl -s "$url/clip/box.php?a=hello")"
expect "an invented cookie" 401 "$(code -b "commander=9999999999-$(printf %064d 0)" "$url/?f=js/main.js")"
expect "an invented HTTP login" 401 "$(code -u admin:admin "$url/?f=js/main.js")"
expect "a wrong password" 403 "$(code -H "Origin: $url" -d password=wrong $url/)"
expect "a login from another page" 403 "$(code -H 'Origin: http://example.com' --data-urlencode "password=$password" $url/)"
rm "$work/jar"
expect "the login" 303 "$(code -c "$work/jar" -H "Origin: $url" --data-urlencode "password=$password" $url/)"
contains "the page" '?f=js/main.js' "$(curl -s -b "$work/jar" $url/)"
curl -s -b "$work/jar" "$url/?f=js/main.js" | cmp - commander/js/main.js && echo "ok a file from inside"
kept() { curl -s -b "$work/jar" -o /dev/null -D - "$url/?f=js/main.js$1" | sed -n 's/^Cache-Control: \(.*\)\r$/\1/p'; }
expect "the browser asks again for a file" no-cache "$(kept '&v=0123456789ab')"
contains "but keeps it if the address says what is in it" immutable "$(kept "&v=$(sha256sum commander/js/main.js | cut -c1-12)")"
expect "the API without its header" 403 "$(code -b "$work/jar" -d 'action=list&path=/' "$url/?f=api.php")"
contains "the API" '"items"' "$(api -d 'action=list&path=/')"
contains "it is not read-only" '"readonly":false,"fixed":false,"single":true' "$(api -d action=setup)"

# ---------------- A lomtár
odd='árvíz 100% #1.txt'
mkdir "$files/dir"; echo one > "$files/$odd"; echo two > "$files/dir/two.txt"
data() { php -r 'echo json_encode(array_map(fn($path) => ["from" => $path], array_slice($argv, 1)));' -- "$@"; }
trashed() { api -d action=trashlist | php -r 'foreach (json_decode(stream_get_contents(STDIN), true)["items"] as $item) if ($item["path"] === $argv[1]) echo $item["id"];' -- "$1"; }
contains "two items go to the trash" '"done":true' "$(api -d action=trash --data-urlencode "data=$(data "$files/$odd" "$files/dir")")"
expect "they are not in their place" "" "$(ls "$files")"
id=$(trashed "$files/$odd"); other=$(trashed "$files/dir")
expect "the trash keeps the content" "one two" "$(cat "$id" "$other/two.txt" | tr '\n' ' ' | sed 's/ $//')"
case "$id" in "$work"/*) echo "FAILED: the trash is inside the website: $id" >&2; exit 1 ;; esac
echo three > "$files/$odd"
contains "restoring asks before it overwrites" '"exists":true' "$(api -d action=trashrestore --data-urlencode "data=$(data "$id")")"
contains "restoring" '"done":true' "$(api -d action=trashrestore -d mode=overwrite --data-urlencode "data=$(data "$id")")"
expect "the file is back" one "$(cat "$files/$odd")"
contains "only the trash can be emptied" 'not in the trash' "$(api -d action=trashpurge --data-urlencode "data=$(data "$files/$odd" "$other/two.txt")")"
contains "deleting from the trash" '"done":true' "$(api -d action=trashpurge --data-urlencode "data=$(data "$other")")"
expect "it is gone" "" "$(trashed "$files/dir")$(ls "$other" 2>/dev/null)"
if [ -d /dev/shm ] && [ -w /dev/shm ] && [ "$(id -u)" != 0 ]; then
  far=$(mktemp -d -p /dev/shm); echo far > "$far/x"
  answer=$(api -d action=trash --data-urlencode "data=$(data "$far/x")")
  left=$(ls "$far"); rm -rf "$far"
  contains "no trash on the system's own drives" '"notrash":true' "$answer"
  expect "and the file stays there" x "$left"
fi

# ---------------- Megszakadt feltöltés és letöltés
put() { # honnan last again a darab
  printf %s "$4" | curl -s -b "$work/jar" -H 'X-Commander: 1' -H 'Content-Type: application/octet-stream' --data-binary @- \
    "$url/?f=api.php&action=upload&path=$files/up.txt&token=0123456789abcdef&mode=new&time=1600000000&offset=$1&last=$2&again=$3"
}
part=$files/.commander-up-0123456789abcdef
contains "the first part of an upload" '"size":4' "$(put 0 0 0 abcd)"
contains "the same once more" '"size":4' "$(put 0 0 1 abcd)"
contains "but only if it says so" 'error' "$(put 0 0 0 abcd)"
printf 'abcd??' > "$part"
contains "a part that arrived only half" '"size":8' "$(put 4 0 1 efgh)"
expect "is written again" abcdefgh "$(cat "$part")"
contains "a late one changes nothing" 'lost a part' "$(put 2 0 1 cd)"
expect "what has arrived stays" abcdefgh "$(cat "$part")"
contains "a body cut on the way is refused" 'was interrupted' "$(php -r 'class ApiError extends Exception {} require "commander/transfer.php"; $_SERVER["CONTENT_LENGTH"] = "4";
  try { requestBody(); } catch (ApiError $e) { echo $e->getMessage(); }')"
contains "the last part" '"size":10' "$(put 8 1 0 ij)"
contains "its answer was lost" '"size":10' "$(put 8 1 1 ij)"
expect "the file is whole" abcdefghij "$(cat "$files/up.txt")"
[ ! -e "$part" ] && echo "ok nothing else is left"
expect "a download goes on" ghij "$(api -d "action=download&path=$files/up.txt&offset=6")"
contains "but not from behind its end" 'Invalid parameter' "$(api -d "action=download&path=$files/up.txt&offset=11")"
rm "$files/up.txt"

# ---------------- Ellenőrző összegek

mkdir "$files/sums"
printf 'one\ntwo' > "$files/sums/$odd"; : > "$files/sums/empty"; head -c 3000000 /dev/zero > "$files/sums/big"
answer=$(api -b "$jar" -d action=checksums --data-urlencode "path=$files/sums" --data-urlencode "data=[\"$odd\",\"empty\",\"nowhere\",\"big\",\"../sums\"]")
expect "checksums, like those of sha256sum" "$(cd "$files/sums" && sha256sum -- "$odd" empty big | cut -c1-64)" "$(echo "$answer" | grep -o '"sum":"[0-9a-f]*' | cut -c8-)"
contains "of a missing file" '{"at":2,"error":"File not found"}' "$answer"
contains "of a directory" '{"at":4,"error":"Not a regular file"}' "$answer"
contains "to the end" '"done":true' "$answer"
if [ "$(id -u)" != 0 ]; then # a root mindent olvas
  mkdir "$files/sums/closed"; echo x > "$files/sums/closed/x"; chmod 0 "$files/sums/closed"
  answer=$(api -b "$jar" -d action=scan --data-urlencode "path=$files" -d 'data=["sums"]')
  contains "a directory that can't be read is marked" 'sums/closed","dir":true,"size":0,"unread":true}' "$answer"
  expect "but only that" 1 "$(echo "$answer" | grep -o unread | wc -l)"
  contains "and it isn't copied as an empty one" '"stop":0,"error":"Access denied"' "$(api -b "$jar" -d action=copy --data-urlencode "data=[{\"from\":\"$files/sums/closed\",\"to\":\"$files/copy\",\"dir\":true,\"unread\":true}]")"
  chmod 700 "$files/sums/closed"
fi
rm -r "$files/sums"

# ---------------- Letöltési linkek
shared='jelentés "2026" <b>.html'
printf '<script>alert(1)</script> 0123456789' > "$files/$shared"
expect "logged out nobody can make a link" 401 "$(code -H 'X-Commander: 1' -d "action=share&path=/etc/passwd&hours=1" "$url/?f=api.php")"
share() { api -d action=share --data-urlencode "path=$1" -d "hours=$2" | sed -n 's/.*"id":"\([0-9a-f]*\)".*/\1/p'; }
contains "a directory has no link" 'Not a regular file' "$(api -d action=share --data-urlencode "path=$files" -d hours=1)"
contains "nor for more than a month" 'Invalid parameter' "$(api -d action=share --data-urlencode "path=$files/$shared" -d hours=9999)"
link=$(share "$files/$shared" 24)
expect "a link" 32 "$(printf %s "$link" | wc -c)"
page=$(curl -s "$url/?f=get/$link")
contains "its page, without a login" 'jelentés &quot;2026&quot; &lt;b&gt;.html' "$page"
case "$page" in *"$files"*) echo "FAILED: the page shows where the file is" >&2; exit 1 ;; esac
curl -s -D "$work/head" "$url/?f=get/$link/file" | cmp - "$files/$shared" && echo "ok the file, without a login"
contains "only as a download" 'attachment; filename="jelent__s _2026_ _b_.html"' "$(cat "$work/head")"
contains "never as a page" 'application/octet-stream' "$(cat "$work/head")"
tag=$(sed -n 's/^ETag: \(.*\)\r$/\1/p' "$work/head")
expect "a broken download goes on" 0123456789 "$(curl -s -H 'Range: bytes=26-' -H "If-Range: $tag" "$url/?f=get/$link/file")"
expect "but starts again if the file changed" 200 "$(code -H 'Range: bytes=26-' -H 'If-Range: "1-1"' "$url/?f=get/$link/file")"
expect "a range outside" 416 "$(code -H 'Range: bytes=999-' "$url/?f=get/$link/file")"
contains "the downloads are counted" '"count":2,"missing":false' "$(api -d action=sharelist)"
for path in "get/" "get/$(printf %032d 0)" "get/$link/other" "get/../api.php" "get/$link/file/x" "get/$link%00"; do
  expect "nothing else: $path" 404 "$(code "$url/?f=$path")"
done
expect "the link gives no other rights" 401 "$(code -H 'X-Commander: 1' -d 'action=list&path=/' "$url/?f=api.php")"
second=$(share "$files/$shared" 1)
record=$(find "$top" -path "*/links/$second"); sed -i 's/"expires":[0-9]*/"expires":1000/' "$record"
expect "an expired link" 404 "$(code "$url/?f=get/$second/file")"
[ ! -e "$record" ] && echo "ok is deleted"
contains "ending a link" '"removed":true' "$(api -d "action=shareend&id=$link")"
expect "it doesn't work any more" 404 "$(code "$url/?f=get/$link/file")"
last=$(share "$files/$shared" 1)
expect "the last one works" 200 "$(code "$url/?f=get/$last")"

# ---------------- Mappák letöltési linkjei
give="$files/képek & más"; mkdir -p "$give/al mappa/mély" "$give/.git" "$give/üres"
printf 'one' > "$give/$odd"; head -c 3000000 /dev/urandom > "$give/al mappa/nagy.bin"; : > "$give/al mappa/mély/nulla"
printf '#!/bin/sh\n' > "$give/run.sh"; chmod 755 "$give/run.sh"; echo '<b>' > "$give/<i>.html"
echo secret > "$give/.env"; echo secret > "$give/.git/config"; echo secret > "$files/outside"
ln -s "$files/outside" "$give/link"; ln -s "$files" "$give/linkdir"; mkfifo "$give/pipe"
folder() { api -d action=sharefolder --data-urlencode "path=$1" -d hours=1; }
idof() { sed -n 's/.*"id":"\([0-9a-f]*\)".*/\1/p'; }
at() { printf '%s' "$url/?f=get/$dir$1&path=$(php -r 'echo rawurlencode($argv[1]);' -- "$2")"; } # mi, hol
expect "logged out nobody can make a link to a directory" 401 "$(code -H 'X-Commander: 1' -d "action=sharefolder&path=/tmp&hours=1" "$url/?f=api.php")"
contains "a file is not a directory" 'Directory not found' "$(folder "$files/outside")"
contains "nor the whole server" 'whole server' "$(folder /)"
own=$(dirname "$(dirname "$(find "$top" -path "*/links/$last")")")
contains "nor the Commander's own directory" 'own files' "$(folder "$own/links")"
contains "nor the file with the password" 'own file' "$(api -d action=share --data-urlencode "path=$work/commander.php" -d hours=1)"
answer=$(folder "$give"); dir=$(echo "$answer" | idof)
contains "a link to a directory" '"programs":false' "$answer"
page=$(curl -s "$url/?f=get/$dir")
contains "its page, without a login" 'képek &amp; más</b>' "$page"
contains "says how much is in it" '5 files, 2.9 MB' "$page"
contains "with the names made harmless" '>&lt;i&gt;.html</a>' "$page"
case "$page" in *"$files"*|*.env*|*.git*|*link*|*pipe*) echo "FAILED: the page shows too much" >&2; exit 1 ;; esac
sub=$(curl -s "$(at '' 'al mappa')")
contains "a directory in it" 'nagy.bin</a></td><td>2.9 MB' "$sub"
contains "and the way back" "<a href=\"?f=get/$dir\">képek &amp; más</a> / al mappa" "$sub"
curl -s -D "$work/head" "$(at /file 'al mappa/nagy.bin')" | cmp - "$give/al mappa/nagy.bin" && echo "ok a file in it"
contains "only as a download" 'attachment; filename="nagy.bin"' "$(cat "$work/head")"
for path in .env .git/config .git link linkdir linkdir/outside pipe .. ../outside "al mappa/../../outside" "al mappa/../run.sh" "$files/outside" "al mappa//nagy.bin" "al mappa/" ./run.sh nothing; do
  expect "not a file for others: $path" 404 "$(code "$(at /file "$path")")"
  expect "nor a directory" 404 "$(code "$(at '' "$path")")$(code "$(at /zip "$path")" | sed 's/404//')"
done
expect "a zero byte" 404 "$(code "$url/?f=get/$dir/file&path=run.sh%00")"
expect "it is not an upload link" 404 "$(code "$url/?f=put/$dir")"
curl -s -D "$work/head" -o "$top/all.zip" "$(at /zip '')"
contains "all of it in a zip" 'filename="k__pek _ m__s.zip"' "$(cat "$work/head")"
expect "of the length it said" "$(sed -n 's/^Content-Length: \(.*\)\r$/\1/p' "$work/head")" "$(wc -c < "$top/all.zip")"
unzip -tq "$top/all.zip" > /dev/null && echo "ok which is not broken"
mkdir "$top/out"; unzip -q "$top/all.zip" -d "$top/out"
rm -r "$give/.env" "$give/.git" "$give/link" "$give/linkdir" "$give/pipe"
diff -r "$give" "$top/out/képek & más" && echo "ok and has everything but the hidden files and the links"
expect "with the times and the rights" "$(cd "$give" && stat -c '%Y %a %n' run.sh "al mappa/nagy.bin")" "$(cd "$top/out/képek & más" && stat -c '%Y %a %n' run.sh "al mappa/nagy.bin")"
tag=$(sed -n 's/^ETag: \(.*\)\r$/\1/p' "$work/head")
for from in 1 40 2000000 $(($(wc -c < "$top/all.zip") - 5)); do
  curl -s -H "Range: bytes=$from-" -H "If-Range: $tag" "$(at /zip '')" | cmp - "$top/all.zip" -i "0:$from" && echo "ok a broken download goes on from $from"
done
expect "a part from the middle" "$(tail -c +1001 "$top/all.zip" | head -c 2000 | sha256sum)" "$(curl -s -H 'Range: bytes=1000-2999' "$(at /zip '')" | sha256sum)"
touch -d @1600000000 "$give/run.sh"
expect "but starts again if something changed" 200 "$(code -H 'Range: bytes=40-' -H "If-Range: $tag" "$(at /zip '')")"
expect "a zip of a directory in it" "al mappa/mély/ al mappa/mély/nulla al mappa/nagy.bin" "$(curl -s "$(at /zip 'al mappa')" > "$top/sub.zip"; unzip -Z1 "$top/sub.zip" | tr '\n' ' ' | sed 's/ $//')"
contains "the downloads are counted" '"kind":"folder"' "$(api -d action=sharelist)"
echo '<?php' > "$give/config.php"
contains "programs in it: the owner is told" '"programs":true' "$(folder "$give")"
site=$(folder "$work" | idof)
page=$(curl -s "$url/?f=get/$site")
case "$page" in *commander.php*) echo "FAILED: the page shows the file with the password" >&2; exit 1 ;; esac
expect "the file with the password can't be reached" 404 "$(code "$url/?f=get/$site/file&path=commander.php")"
above=$(folder "$top" | idof)
expect "not from above either" 404 "$(code "$url/?f=get/$above/file&path=site/commander.php")"
curl -s "$url/?f=get/$above/zip" > "$top/files/above.zip"
expect "nor is it in the zip" 0 "$(unzip -Z1 "$top/files/above.zip" | grep -c 'site/commander.php\|\.commander-' || true)"
rm -r "$top/files/above.zip" "$top/all.zip" "$top/sub.zip" "$top/out"
api -d "action=shareend&id=$dir" > /dev/null
expect "an ended link to a directory" "404 404 404" "$(code "$url/?f=get/$dir") $(code "$(at /file run.sh)") $(code "$(at /zip '')")"
dir=$above

# ---------------- A linuxos segédprogram csomagja: a letöltésekor, illetve a telepítéskor áll össze a szerveres programokból
package=web-volkov-commander-helper-linux.tar.gz
if [ -f helper/dist/server-linux-amd64 ] && [ -f helper/dist/server-linux-arm64 ] && [ -f helper/dist/start.sh ]; then
  same() { # leírás csomag
    rm -rf "$top/linux"; mkdir "$top/linux"; gzip -t "$2"; tar -xzf "$2" -C "$top/linux"
    expect "$1: what is in it" "644 licenses.txt 755 start.sh 755 web-volkov-commander-helper-linux-amd64 755 web-volkov-commander-helper-linux-arm64" \
      "$(cd "$top/linux" && stat -c '%a %n' * | LC_ALL=C sort -k 2 | tr '\n' ' ' | sed 's/ $//')"
    for file in licenses.txt start.sh; do cmp "helper/dist/$file" "$top/linux/$file"; done
    for machine in amd64 arm64; do cmp "helper/dist/server-linux-$machine" "$top/linux/web-volkov-commander-helper-linux-$machine"; done
    echo "ok $1: the same programs"
  }
  curl -s -b "$work/jar" -D "$work/head" -o "$top/$package" "$url/?f=helper/$package"
  same "the Linux package" "$top/$package"
  expect "of the length it said" "$(wc -c < "$top/$package")" "$(sed -n 's/^Content-Length: \(.*\)\r$/\1/p' "$work/head")"
  contains "under its own name" "filename=\"$package\"" "$(cat "$work/head")"
  expect "the page can ask whether it is there" "200 0" "$(curl -s -I -b "$work/jar" -o /dev/null -w '%{http_code} %{size_download}' "$url/?f=helper/$package")"
  php -d memory_limit=64M dist/commander-install.php "$top/installed" example.com > /dev/null
  same "the installed one" "$top/installed/helper/$package"
  rm -r "$top/linux" "$top/installed" "$top/$package"
else
  expect "packed without the Linux programs there is no package" 404 "$(code -b "$work/jar" "$url/?f=helper/$package")"
fi
expect "nobody gets it without a login" 401 "$(code "$url/?f=helper/$package")"

# ---------------- Feltöltési linkek
inbox="$files/be [érkező]"; mkdir "$inbox"; echo old > "$inbox/a.txt"
upload() { api -d action=shareupload --data-urlencode "path=$1" -d hours=1 -d "limit=$2"; }
sendpart() { # link jel honnan last again név darab
  printf %s "$7" | curl -s -H 'X-Commander: 1' -H 'Content-Type: application/octet-stream' --data-binary @- \
    "$url/?f=put/$1/part&token=$2&offset=$3&last=$4&again=$5&time=1600000000&name=$(php -r 'echo rawurlencode($argv[1]);' -- "$6")"
}
step() { curl -s -X POST -H 'X-Commander: 1' "$url/?f=put/$1/$2&token=$3"; }
one=0123456789abcdef01234567
expect "logged out nobody can make an upload link" 401 "$(code -H 'X-Commander: 1' -d "action=shareupload&path=/tmp&hours=1&limit=9" "$url/?f=api.php")"
contains "no upload link into the website" 'inside the website' "$(upload "$work" 1000)"
ln -s "$work" "$files/sneaky"; contains "not even through a link" 'inside the website' "$(upload "$files/sneaky" 1000)"; rm "$files/sneaky"
contains "nor into the Commander's own directory" "own files" "$(upload "$own/links" 1000)"
contains "nor without a limit" 'Invalid parameter' "$(upload "$inbox" 0)"
in=$(upload "$inbox" 60 | idof)
expect "an upload link" 32 "$(printf %s "$in" | wc -c)"
page=$(curl -s "$url/?f=put/$in")
contains "its page, without a login" 'be [érkező]</b>' "$page"
case "$page" in *"$files"*|*a.txt*) echo "FAILED: the page shows too much" >&2; exit 1 ;; esac
expect "its program, without a login" 200 "$(code "$url/?f=put/page.js")"
expect "it is not a download link" 404 "$(code "$url/?f=get/$in/file")"
contains "a download link is not an upload link" 'expired' "$(sendpart "$last" $one 0 1 0 x.txt x)"
contains "the first part" '{"size":4,"done":false}' "$(sendpart "$in" $one 0 0 0 a.txt abcd)"
contains "where it is" '{"size":4,"done":false}' "$(step "$in" state $one)"
contains "the last part" '{"size":8,"done":true}' "$(sendpart "$in" $one 4 1 0 a.txt efgh)"
contains "its answer was lost" '"done":true' "$(sendpart "$in" $one 4 1 1 a.txt efgh)"
expect "nothing is overwritten" "old abcdefgh" "$(cat "$inbox/a.txt") $(cat "$inbox/a (2).txt")"
before=$(ls -A "$files" "$work" "$top"); n=0
for name in ../../evil.php .htaccess 'x.PHP.jpg' 'a\b/shell.phtml' '.user.ini' 'cv.php. ' 'ok.tar.gz' "$(printf 'fdp\342\200\256gpj.exe')" '..' "$(printf 'x%.0s' $(seq 300)).jpeg"; do
  n=$((n + 1)); sendpart "$in" "$(printf %024d $n)" 0 1 0 "$name" x > /dev/null
done
expect "the names are made harmless" "_ _.htaccess _user.ini a (2).txt a.txt cv_php.txt evil_php.txt fdpgpj.exe ok.tar.gz shell_phtml.txt x_PHP.jpg $(printf 'x%.0s' $(seq 195)).jpeg" \
  "$(ls -A "$inbox" | LC_ALL=C sort | tr '\n' ' ' | sed 's/ $//; s/_htaccess/_.htaccess/')"
expect "nothing got out of the directory" "$before" "$(ls -A "$files" "$work" "$top")"
[ -z "$(find "$inbox" -type f -perm /111)" ] && echo "ok and nothing can be run"
contains "the limit" 'no more: the file is larger' "$(sendpart "$in" ffffffffffffffffffffffff 0 1 0 big "$(printf %060d 0)")"
contains "a part that fits" '"size":30' "$(sendpart "$in" ffffffffffffffffffffffff 0 0 0 big "$(printf %030d 0)")"
contains "is counted" '"bytes":48' "$(api -d action=sharelist)"
step "$in" cancel ffffffffffffffffffffffff > /dev/null
contains "until it is cancelled" '"count":11,"bytes":18' "$(api -d action=sharelist)"
expect "and nothing is left of it" 0 "$(ls -A "$inbox" | grep -c commander-up || true)"
contains "without the header nothing" 'Invalid request' "$(curl -s -X POST "$url/?f=put/$in/state&token=$one")"
for bad in xyz ../../../etc/passwd "$one/../x"; do contains "a wrong token: $bad" 'Invalid request' "$(step "$in" state "$bad")"; done
chmod 555 "$inbox"
[ "$(id -u)" = 0 ] || { answer=$(sendpart "$in" eeeeeeeeeeeeeeeeeeeeeeee 0 1 0 x x)
  contains "an error" 'could not save' "$answer"; case "$answer" in *"$files"*) echo "FAILED: the error names the directory" >&2; exit 1 ;; esac; }
chmod 755 "$inbox"
api -d 'action=readonly&on=1' > /dev/null
contains "read-only: no new upload link" 'read-only' "$(upload "$inbox" 100)"
contains "read-only: the old one receives nothing" 'nothing now' "$(sendpart "$in" eeeeeeeeeeeeeeeeeeeeeeee 0 1 0 x x)"
api -d 'action=readonly&on=0' > /dev/null
api -d "action=shareend&id=$in" > /dev/null
contains "an ended upload link" 'expired' "$(sendpart "$in" eeeeeeeeeeeeeeeeeeeeeeee 0 1 0 x x)"
expect "its page" 404 "$(code "$url/?f=put/$in")"
in=$(upload "$inbox" 60 | idof)

# ---------------- Jelszócsere, új változat
new='a completely new one'
expect "changing the password needs the present one" 200 "$(code -b "$work/jar" -H "Origin: $url" -d password=wrong --data-urlencode "new=$new" --data-urlencode "again=$new" "$url/?f=password")"
expect "changing the password" 303 "$(code -b "$work/jar" -c "$work/jar2" -H "Origin: $url" --data-urlencode "password=$password" --data-urlencode "new=$new" --data-urlencode "again=$new" "$url/?f=password")"
expect "the other browsers are logged out" 401 "$(code -b "$work/jar" "$url/?f=js/main.js")"
expect "the download links ended too" 404 "$(code "$url/?f=get/$last")"
expect "those to directories" 404 "$(code "$url/?f=get/$dir")"
expect "and the upload links" 404 "$(code "$url/?f=put/$in")"
expect "this one is not" 200 "$(code -b "$work/jar2" "$url/?f=js/main.js")"
php dist/commander.php upgrade "$work/commander.php" > /dev/null
expect "an upgrade from the command line keeps the password" 200 "$(code -b "$work/jar2" "$url/?f=js/main.js")"
printf '%s\n%s\nn\n' "$password" "$password" | php "$work/commander.php" setup > /dev/null
expect "a password from the command line" 303 "$(code -H "Origin: $url" --data-urlencode "password=$password" $url/)"
if printf 'short\nshort\nn\n' | php "$work/commander.php" setup > /dev/null 2>&1; then
  echo "FAILED: it accepted a short password" >&2; exit 1
fi
echo "ok a short password is refused there too"

# ---------------- A külön fájlokból álló változat: nincs saját jelszava, ezért csak olvas
kill $server; wait $server 2>/dev/null || true
cp -r commander "$work/files"
(cd "$work" && exec php -S 127.0.0.1:$port -t files >/dev/null 2>&1) & server=$!; ready
expect "separate files: without config.php nothing" 500 "$(code -H 'X-Commander: 1' -d 'action=list&path=/' $url/api.php)"
echo "<?php const ALLOWED_HOSTS = ['127.0.0.1'];" > "$work/files/config.php"
separate() { curl -s -H 'X-Commander: 1' "$url/api.php" "$@"; }
contains "separate files: reading" '"items"' "$(separate -d 'action=list&path=/')"
contains "separate files: no download links" "Only commander.php" "$(separate -d 'action=share&path=/etc/hostname&hours=1')"
contains "separate files: always read-only" '"readonly":true,"fixed":true' "$(separate -d action=setup)"
for action in run save delete trash trashpurge upload readonly clipcreate; do
  contains "separate files: no $action" 'This copy is read-only' "$(separate -d "action=$action&path=/tmp&command=id&on=0")"
done
echo "<?php const ALLOWED_HOSTS = ['127.0.0.1']; const FULL_ACCESS = true;" > "$work/files/config.php"
contains "separate files: everything, if config.php says so" '"cwd"' "$(separate -d 'action=run&path=/tmp&command=true&cols=80&rows=25')"
