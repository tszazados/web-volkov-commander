# tszazados' web commander

A two-panel file manager and command line in the browser, in the spirit of the DOS-era **Volkov Commander**:
blue panels, F-key bar, drive chooser, F3 viewer, F4 editor, F5 copy, F6 move, F7 mkdir, F8 delete,
directory tree, find file, user menu and a real shell underneath.

The server side is a few PHP files; the screen is drawn on a canvas by plain JavaScript modules, with no
build step and no dependencies.

## A tribute

Volkov Commander was written by Vsevolod V. Volkov in the 1990s. It was tiny and lightning fast, and for
many of us it *was* the computer: we learned DOS through its panels. This project borrows its look and its
keys to say thank you. It is an independent web program, not affiliated with or endorsed by its author, and
it contains no code from it.

## What it can do

- Browse, view, edit, copy, move and delete files on the server, with progress bars and the familiar
  overwrite / append / skip questions.
- **Multi-rename** (Ctrl+M): new names from signs (`[N]`, `[E]`, counter, file date, the date a photo was taken),
  find and replace with regular expressions, letter case, or by editing the names as text. A live list shows the
  old and new names, nothing starts while two would collide, existing files are never overwritten, and the last
  rename can be undone.
- **Find file** (Alt+F7) by name, content, size, date and depth, with exclusions and regular expressions. "to Panel"
  puts the results into a panel, where they can be copied, deleted or renamed like the files of one directory.
  It can look into archives too, even into archives inside archives.
- **All files below** (Ctrl+B): the files of a directory and all its subdirectories in one panel.
- **Temporary panel** (Commands menu): collect files from several directories, drives and connections into one list,
  then copy, move, rename or pack them together.
- **Saved searches and rename templates**: "saVed" in the Find File and Multi-rename windows.
- **Quick search** (Alt+letter): jumps to the file while you type, looks anywhere in the names, and lists only the
  matching files; both can be turned off in its window.
- **Pictures and PDF files** in the viewer (F3) and the quick view (Ctrl+Q); PDF with search, zoom and passwords.
- **Documents**: F3 and Ctrl+Q show the text of docx, xlsx, pptx, odt, ods and odp files, and Find file looks inside
  them. No office program is needed: `helper/document.go` reads them.
- **Videos and music** (F3): whatever the browser can play (mp4, webm, mp3, ogg, flac, wav...), from the server, your
  computer or a network connection, without downloading the whole file first.
- **Ten color schemes** (Options menu, Colors), the original blue among them, and Shift+F11 puts twice as many characters
  on the screen.
- **Find duplicates** (Commands menu): files with the same content, compared by size and SHA-256, on the server, on your
  computer, on network connections and in local folders. It can select all but the newest or oldest copy, and warns
  before every copy of a file would be deleted.
- **Synchronize directories** (Commands menu): compares the directories of the two panels, subdirectories included,
  by date, contents or size, wherever they are (server, computer, network connection, archive, local folder). The list
  shows what would happen to each file and can be changed line by line. Nothing is deleted unless you ask for an exact
  copy, the deletions are listed first, and what can't be read is never touched.
- **Your own keys** (Options menu, Keyboard): every key of the panels, the viewer and the editor can be changed, and
  commands without a key can get one. The menus and the key bar follow it.
- **Mouse**: click, double click, drag, wheel and right button (select) work everywhere, with a character cursor.
- **Read-only server** (Options menu): refuses every change and command on the server, from any browser.
- Run shell commands on the server; their output scrolls under the panels (Ctrl+O hides the panels).
- **Archives as folders**: Enter opens zip, 7z, rar, iso, tar and gz, bz2, xz, zst files, on the server, on
  your computer and on network connections. Files can be viewed and copied out of all of them; zip and tar
  (also .tar.gz, .tar.xz, .tar.zst) can be changed in place, and Shift+F5 packs files into a new one. Nothing
  has to be installed for it: on the server the same program does the work as on your computer
  (`helper/server-linux-amd64` or `-arm64`, started by `archive.php` for one request at a time). A change always
  writes a new file first, so an interrupted operation leaves the old archive intact. With 7-Zip or
  WinRAR (`7z`, `rar`) on the computer or server where the archive is, 7z and rar files can be changed and created
  too; neither program is included. Password-protected zip, 7z and rar files open after asking for the password,
  which only the browser tab remembers, and Shift+F5 can create them. Not supported yet: UDF disc images, and
  archives in "local folders" (see below).
- **Local folders** (Chrome, Edge): in the drive chooser (Alt+F1, Alt+F2) "Add local folder" opens a folder
  of the computer running the browser as drive L: (then M:, N:, O:, P:). Copying between such a folder and
  the server uploads or downloads.
- **Drag and drop**: files and folders dragged from the desktop onto a panel are copied into its directory.
- **Clipboard**: Ctrl+C, Ctrl+X and Ctrl+V copy and move files between panels, drives and Commander windows. Files
  copied in Explorer or another file manager, and screenshots, can be pasted into a panel. With the helper on
  Windows it works the other way too: files copied in the Commander can be pasted into Explorer. Ctrl+Ins copies
  the file names. (Comparing directories, Ctrl+C in Volkov Commander, is in the Commands menu.)
- **Phone clipboard** (Android): copy an image on the phone, paste it on the computer, and back. In the Commands
  menu "Phone clipboard" shows a code; scan it with the phone's camera, install the app from the page that
  opens, and connect. From Windows everything you copy (text or image) appears on the phone by itself, while its
  screen is on; from the phone it takes one tap: the "Clipboard to PC" quick settings tile, or Share,
  "Computer's clipboard", because Android doesn't let apps watch the clipboard. A computer with Linux can only
  receive (it needs wl-clipboard or xclip). The devices don't have to be on the same network: the content goes
  through a mailbox on the Commander's server (`clip/box.php`), encrypted by the sender with a key only the
  paired devices have. The server hands out only the last item, for ten minutes, then deletes it at the next
  request of any device. Contents that password managers mark as secret are not sent. It needs HTTPS, and the
  exception shown below in the Apache configuration.
- **This computer**: a small helper program for Windows and Linux (`helper/`) puts every drive of the
  computer running the browser into the drive chooser, with paths starting with `pc:/`. It listens only on
  127.0.0.1, and a page gets access only after you type the code the helper shows in a notification.
  It has no window in the way: only an icon in the system tray (click: its messages; right click: automatic
  start, exit). When the server has a newer version than the running one, the Commander hands it over, and one
  click (there, or in the menu of the icon) upgrades it. The helper downloads nothing by itself, and accepts only
  newer programs signed with the key of the releases (`helper/update.pub`).
  On Linux the icon needs a desktop with a tray (KDE, or GNOME with the AppIndicator extension); without
  one it runs in the terminal.
  It can also run commands in this computer's directories and open files with their programs (Enter), but only after
  you allow it in the menu of its icon ("Allow commands from the Commander", or `-commands on`). It is off by default,
  no page can turn it on, a browser paired later doesn't get it, and every command is listed in its window.
- **Network connections** (SFTP, FTPS and FTP): "Network connections" in the drive chooser keeps a list of
  servers, and the helper connects to them from the browser's computer, so passwords never pass through the
  Commander's server. Paths look like `net:name/var/www`. The first time a server shows its key fingerprint;
  if the key changes later, you get a warning before any password is sent. Passwords and key passphrases are
  saved only if you ask, in `network.json` next to the helper's settings: encrypted for your user on Windows
  (DPAPI), elsewhere protected only by the file's permissions. OpenSSH key files work; PuTTY keys have to be
  exported to OpenSSH format; two-factor prompts are not supported yet. FTPS never falls back to plain FTP;
  a certificate that the system can't verify has to be accepted once. FTP uses passive mode only and can't
  create links.

## Install

Requirements: PHP 8.3 or newer with a web server (Apache with PHP-FPM is what it is developed on).

> **The Commander runs any command as the web server's user. Never make it reachable without a password.**

Either copy `commander/` to the web server, or build the single-file installer:

```sh
tools/build-helper.sh              # the helper programs, needs Go; without them archives can't be opened
php tools/pack.php                 # makes dist/commander-install.php, with the helpers if they were built
php dist/commander-install.php /var/www/commander example.com
```

The installer can also be opened in a browser if it sits in a password-protected folder: it installs into a
folder next to itself. An existing installation is upgraded and its `config.php` is kept.

`config.php` (see `config.example.php`) lists the host names the Commander is reached by; requests for any
other name are refused, so a foreign domain can't point a browser at it.

Example Apache configuration:

```apache
Alias "/commander" "/var/www/commander"
<Directory "/var/www/commander">
    SSLRequireSSL
    AuthType Basic
    AuthName "Commander"
    AuthUserFile /etc/httpd/commander.htpasswd
    Require valid-user
    Options None
    AllowOverride None
    DirectoryIndex index.html
</Directory>

# Only for the phone clipboard: the phone can't log in, so this one folder is open. It has its own keys, runs
# nothing and gives access to no files. Leave it out if you don't need it.
<Directory "/var/www/commander/clip">
    AuthType None
    Require all granted
</Directory>
```

The phone clipboard keeps its data in `/var/lib/commander`, which has to be writable for PHP.

## Build the helper yourself

With [Go](https://go.dev) installed, on Windows or Linux:

```sh
cd helper
go build        # on Windows: go build -ldflags "-H windowsgui", so that no console window opens
go test ./...   # also runs the SFTP tests against OpenSSH's sftp-server, if it is installed,
                # and the FTP tests against a small built-in server
```

Upgrades are signed by `UPDATE_KEY=key.pem tools/sign-update.sh` after `tools/build-helper.sh`. For your own builds make
your own key (`openssl genpkey -algorithm ed25519`), and put its public half in `helper/update.pub`; without a signed
`update.txt` the Commander only offers the download.

The Android app needs no Gradle, only the Android SDK and a JDK: `ANDROID_HOME=… tools/build-android.sh`.

## Layout

| Folder      | What                                                                 |
|-------------|----------------------------------------------------------------------|
| `commander` | The web program: `index.html`, `js/`, and the PHP API (`api.php`)   |
| `helper`    | The local helper program (Go; SSH and SFTP from golang.org/x/crypto and pkg/sftp; the FTP client is its own) |
| `android`   | The phone clipboard's app (plain Java, no libraries)                 |
| `tools`     | `pack.php`, the installer builder, `build-helper.sh`, and `licenses.sh`, which collects the licenses of the libraries |

## Fonts

The panels use [Victor Mono](https://github.com/rubjo/victor-mono-font) (SIL Open Font License 1.1, see
`commander/fonts/LICENSE-VictorMono.txt`). Box-drawing characters are drawn by the program itself.

## PDF

`commander/pdf/` holds [pdf.js](https://mozilla.github.io/pdf.js/) by Mozilla (Apache License 2.0), version 6.5.438,
from the `pdfjs-dist` package: `legacy/build/pdf.min.mjs` as `pdf.js`, `legacy/build/pdf.worker.min.mjs` as
`worker.js`, with its `cmaps`, `standard_fonts` (as `fonts`) and `wasm` directories and their licenses.

## License

Author: tszazados (Opus 5.6)

Copyright (C) 2026 tszazados. Free software under the [GNU Affero General Public License 3.0](LICENSE): you may
use, change and share it, but whoever gets a changed version, or uses one over the network, must be able to get
its source code too. The licenses of the libraries in the helper program are in `helper/licenses.txt`; the
program prints them with `-licenses`.
