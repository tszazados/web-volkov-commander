# tszazados' web commander

A two-panel file manager and command line in the browser, in the spirit of the DOS-era **Volkov Commander**.
PHP on the server, plain JavaScript on a canvas in the browser, no build step, no dependencies. Author: tszazados (Opus 5.6).

**[Try the demo](https://tszazados.github.io/web-volkov-commander/)** (it runs entirely in your browser, there is no server
behind it) · **[Download](https://github.com/tszazados/web-volkov-commander/releases/latest)**

![The panels, with the quick view of a picture](docs/screenshot.png)

## What it can do

- The keys you remember: F3 view, F4 edit, F5 copy, F6 move, F7 mkdir, F8 delete, Alt+F7 find, Ctrl+O and a real shell.
  Every key can be changed. The mouse works too.
- **Archives as folders**: zip, 7z, rar, iso, tar, gz, bz2, xz, zst, with passwords. zip and tar can be changed in place, 7z
  and rar with 7-Zip or WinRAR installed. No UDF images.
- **Viewer** (F3, quick view Ctrl+Q): text, hex, pictures, PDF, the text of docx, xlsx, pptx, odt, ods, odp, videos and music.
- **Find**: by name, content (in documents and archives too), size, date; the results are a panel to work with. Duplicates.
- **Favorite directories** (Ctrl+D, then a digit) and **tabs** (Ctrl+Up, Ctrl+Left, Right), drawn into the top line of the panel;
  the tabs can be turned off.
- **Many files at once**: multi-rename with undo, synchronize directories, all files below in one panel, temporary panel.
- **This computer**: a small helper program (Windows, Linux) shows the drives of the computer running the browser, and
  connects to **SFTP, FTPS and FTP** servers. Chrome and Edge can open single folders without it.
- **Phone clipboard** (Android): copy on the phone, paste on the computer, and back.
- Quick search and filter while typing, drag and drop, ten color schemes, 80×25 to 226 columns.

## Install

Needs PHP 8.3 or newer on Linux. **Whoever gets in can run any command as the web server's user**, so choose the password
accordingly.

**One file**: download `commander.php`, then

```sh
php commander.php setup                # asks for a password, and writes its hash into the file
```

and copy it to the web server, or try it at once on your own computer:

```sh
PHP_CLI_SERVER_WORKERS=8 php -S 127.0.0.1:8080 commander.php
```

Everything is inside, the helper programs and the phone's app too. It needs HTTPS (or `localhost`). Apache works as it is; for
nginx the PHP block has to be `location ~ \.php(/|$)` with `fastcgi_split_path_info ^(.+?\.php)(/.*)$`.

**Separate files**, protected by the web server's own password (faster on a server without opcache):

```sh
php commander-install.php /var/www/commander example.com      # later upgrades it, and keeps config.php
```

```apache
Alias "/commander" "/var/www/commander"
<Directory "/var/www/commander">
    SSLRequireSSL
    AuthType Basic
    AuthName "Commander"
    AuthUserFile /etc/httpd/commander.htpasswd
    Require valid-user
    AllowOverride None
    DirectoryIndex index.html
</Directory>
# Only for the phone clipboard, because the phone can't log in:
<Directory "/var/www/commander/clip">
    AuthType None
    Require all granted
</Directory>
```

Settings, the user menu and the phone clipboard's data are kept in `/var/lib/commander`; create it, writable for PHP.

**The helper** is offered by the Commander itself: Alt+F1, This computer.

## Build

Needs PHP and [Go](https://go.dev); the Android SDK and a JDK only for the phone's app.

```sh
tools/build-helper.sh                  # helper/dist/: the helper for Windows and Linux, and the server's archive program
ANDROID_HOME=… tools/build-android.sh  # android/dist/: the phone's app (optional)
php tools/pack.php                     # dist/commander.php (one file) and dist/commander-install.php
tools/build-demo.sh                    # dist/demo/: the demo, static files for any web server
```

Without the first step the pack has no helper, and archives and documents can't be opened on the server. Only the helper, on
Windows: `cd helper`, then `go build -ldflags "-H windowsgui"`.

Tests: `node --test tests/*.test.mjs`, `tests/single.sh`, and `go test ./...` in `helper/`.

Your own builds of the helper can upgrade themselves with your own key: `openssl genpkey -algorithm ed25519`, its public half
in `helper/update.pub`, then `UPDATE_KEY=key.pem tools/sign-update.sh` after building.

## Security

- **The server**: `commander.php` has its own login: bcrypt, about one guess a second, a signed `HttpOnly`, `SameSite=Strict`
  cookie for 24 hours, and it refuses plain HTTP. The separate files rely on the web server's password, and answer only to the
  host names in `config.php`. Other web pages can't send requests in either case. Read-only mode: F9, Options.
- **The helper** listens only on 127.0.0.1, and a page gets in only with the code the helper shows. Running commands is off, and can
  be allowed only in the helper's own menu, never by a page. It downloads nothing, and accepts only upgrades signed with the
  release key.
- **SFTP and FTP passwords** never pass through the server. Saved ones are encrypted on Windows (DPAPI), elsewhere only protected by
  the file's permissions. A changed server key gives a warning before any password is sent. FTPS never falls back to FTP.
- **The phone clipboard** is encrypted between your devices; the server forgets it after ten minutes.
- **The demo** has no server: the helper's code runs in the page, on a disk in its memory, and the page is not allowed to connect
  anywhere.
- The Windows programs are not code-signed, so Windows warns at the first start, and some virus scanners guess wrong. Every release links the
  scan results; or build it yourself.

Found a hole? Please report it privately: Security, Report a vulnerability.

## What is where

| Folder | |
|---|---|
| `commander` | the web program: `js/`, and the PHP API (`api.php`) |
| `helper` | the helper, in Go; the same program opens archives on the server |
| `android` | the phone clipboard's app, plain Java |
| `demo` | the demo's disk, and what connects it to the page |
| `tools` | the build scripts |

## Thanks

Volkov Commander was written by Vsevolod V. Volkov in the 1990s. It was tiny and lightning fast, and for many of us it *was* the
computer. This is an independent program, not affiliated with or endorsed by its author, and contains no code from it.

Fonts: [Victor Mono](https://github.com/rubjo/victor-mono-font) (SIL OFL 1.1). PDF: [pdf.js](https://mozilla.github.io/pdf.js/)
6.5.438 by Mozilla (Apache 2.0), in `commander/pdf/`. The libraries of the helper: `helper/licenses.txt`.

## License

Copyright (C) 2026 tszazados. [GNU Affero General Public License 3.0](LICENSE): use, change and share it, but whoever gets a changed
version, or uses one over the network, must be able to get its source too.
