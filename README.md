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
- **This computer**: a small helper program for Windows and Linux (`helper/`) puts every drive of the
  computer running the browser into the drive chooser, with paths starting with `pc:/`. It listens only on
  127.0.0.1, and a page gets access only after you type the code the helper shows in a notification.
  It has no window in the way: only an icon next to the clock (click: its messages; right click: automatic
  start, exit). When the server has a newer version than the running one, the Commander offers it.
  On Linux the icon needs a desktop with a tray (KDE, or GNOME with the AppIndicator extension); without
  one it runs in the terminal.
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
```

## Build the helper yourself

With [Go](https://go.dev) installed, on Windows or Linux:

```sh
cd helper
go build        # on Windows: go build -ldflags "-H windowsgui", so that no console window opens
go test ./...   # also runs the SFTP tests against OpenSSH's sftp-server, if it is installed,
                # and the FTP tests against a small built-in server
```

## Layout

| Folder      | What                                                                 |
|-------------|----------------------------------------------------------------------|
| `commander` | The web program: `index.html`, `js/`, and the PHP API (`api.php`)   |
| `helper`    | The local helper program (Go; SSH and SFTP from golang.org/x/crypto and pkg/sftp; the FTP client is its own) |
| `tools`     | `pack.php`, the installer builder, `build-helper.sh`, and `licenses.sh`, which collects the licenses of the libraries |

## Fonts

The panels use [Victor Mono](https://github.com/rubjo/victor-mono-font) (SIL Open Font License 1.1, see
`commander/fonts/LICENSE-VictorMono.txt`). Box-drawing characters are drawn by the program itself.

## License

Copyright (C) 2026 tszazados. Free software under the [GNU Affero General Public License 3.0](LICENSE): you may
use, change and share it, but whoever gets a changed version, or uses one over the network, must be able to get
its source code too. The licenses of the libraries in the helper program are in `helper/licenses.txt`; the
program prints them with `-licenses`.
