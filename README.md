# tszazados' web commander

A two-panel file manager and command line in the browser, in the spirit of the DOS-era **Volkov Commander**.
PHP on the server, plain JavaScript on a canvas in the browser, no build step, no dependencies. Author: tszazados (Opus 5.6).

**[Try the demo](https://tszazados.github.io/web-volkov-commander/)** (it runs entirely in your browser, there is no server
behind it) · **[Download](https://github.com/tszazados/web-volkov-commander/releases/latest)**

![The panels, with the quick view of a picture](docs/screenshot.png)

## What it can do

- The keys you remember: F3 view, F4 edit, F5 copy, F6 move, Shift+F6 rename in place, F7 mkdir, F8 delete, Alt+F7 find, Ctrl+O and a real shell.
  Every key can be changed, and a command can have more than one. The mouse works too.
- **Look for a command**: press Shift twice (or Ctrl+F9, or F9, Menu Search) and type what you want, like "color" or "sort size". It finds the menu items, and tells their keys.
- **Four views of a panel**: full (name, size, date), brief and medium (three or two columns of names), and permissions (rights and owner).
- **Archives as folders**: zip, 7z, rar, iso, tar, gz, bz2, xz, zst, with passwords. zip and tar can be changed in place, 7z
  and rar with 7-Zip or WinRAR installed. No UDF images.
- **Viewer** (F3, quick view Ctrl+Q): text, hex, pictures, PDF, the text of docx, xlsx, pptx, odt, ods, odp, videos and music.
- **Colored source code** in the viewer and the editor: PHP, JavaScript, TypeScript, JSON, HTML, XML, CSS, SQL, shell, Python, ini, YAML.
- **Find**: by name, content (in documents and archives too), size, date; the results are a panel to work with. Duplicates. Several searches can go on in the background, each opens a tab when it is ready.
- **Favorite directories** (Ctrl+D, then a digit) and **tabs** (Ctrl+Up, Ctrl+Left, Right), drawn into the top line of the panel;
  the tabs can be turned off. Alt+F12 lists the recent directories.
- **File names colored by type**: directories, programs, archives, pictures and music, hidden files. It can be turned off.
- **A command on every selected file** (Ctrl+G), like `convert !.! !.png`.
- **Column selection** in the editor (Alt+Shift+arrows, or Alt and the mouse): type into many lines at once, cut and paste columns.
- **Trash**: what F8 deletes can be restored (Shift+F8), on the server and on your own computer, where it is the Recycle Bin.
- **Links for others** (Ctrl+K): to download a file or a whole directory from the server, or to upload into one of its directories. Whoever has the link needs no login, until it expires or you end it.
- **Background jobs**: copying, moving, packing and deleting can go on in the background, one after the other in a queue, while you work (Shift+F2 shows them).
- **A lost connection** doesn't lose the copy: uploads and downloads go on where they stopped, large uploads even after the page was closed.
- **Compare two files** side by side (Shift+F3), with the differing words marked, and copy the differences from one to the other; from any two places.
- **Checksums** (F9, Files): the SHA-256 of files and whole directories, also inside archives, saved in the form of `sha256sum`; and files checked against such a list (`SHA256SUMS`, `name.sha256`).
- **Many files at once**: multi-rename with undo, synchronize directories, all files below in one panel, temporary panel.
- **This computer**: a small helper program (Windows, Linux) shows the drives of the computer running the browser, and
  connects to **SFTP, FTPS and FTP** servers, and opens the files of an **Android phone** (ADB). Chrome and Edge can open single
  folders without it.
- **Phone clipboard** (Android): copy on the phone, paste on the computer, and back.
- Quick search and filter while typing, drag and drop, ten color schemes, 80×25 to 240 columns and more.

## Install

**You have a website and an FTP login? That is enough.** The website needs PHP 8.1 or newer on Linux (nearly every web hosting has
that) and HTTPS. A Windows server (IIS) won't do; the computer you use it from can be anything.

1. Download **[commander.php](https://github.com/tszazados/web-volkov-commander/releases/latest)**. This one file is everything. You
   may rename it.
2. Upload it with your FTP program into the folder of your website.
3. Open `https://your-site.example/commander.php` right away, and choose a password.

It starts only when it has a password. It writes the password's hash into itself, never the password. If the web server doesn't let
it do that, it says so, and gives you a small file, `commander-login.php`, to upload next to it. The first password can be chosen in
the first 30 minutes after the upload, so that a stranger can't do it before you; later just upload the file again.

**Whoever knows this password can do everything the website's owner can**: read and change all files, run commands. Make it long, and
use it nowhere else.

### What to set for what

| To use | You need |
|---|---|
| Panels, copying, viewer, editor, find | nothing more |
| Command line; archives and documents on the server | a hosting that lets PHP start programs (`proc_open`). Many cheap ones don't; the Commander tells you |
| Drives of your own computer | the helper: Alt+F1, This computer (or F9, Commands, download helper program), download, start it. It shows a code; type that into the page. Archives there open without the server |
| SFTP, FTPS, FTP servers | the helper, and the login of that server. It can remember the password, on your computer only |
| Files of an Android phone | the helper, and Google's [platform-tools](https://developer.android.com/tools/releases/platform-tools) (adb) on your computer; Android 8 or newer with USB debugging turned on. Then Alt+F1, Android phone |
| Files that only an administrator may read or change, on your own computer | the helper: when something is not permitted, the error window offers "as administrator", and your computer asks for the password in its own window. On Linux this needs polkit (`pkexec`), which most desktops have |
| Label of a Windows drive | the helper: F9, Commands, Volume label. For the built-in disks Windows asks for an administrator's permission |
| Commands on your own computer | the helper. Its icon in the system tray, right click, turns them off |
| Phone clipboard | the helper, then F9, Commands, phone cLipboard: scan the code with an Android phone; that page gives the app, and connects it |

**The helper on Linux** is a `tar.gz`. This unpacks and starts it (the Commander shows it too, after the download):

```sh
mkdir -p ~/web-commander && cd ~/web-commander &&
tar -xzf "$(xdg-user-dir DOWNLOAD)"/web-*-helper-linux.tar.gz &&
~/web-commander/start.sh
```

Next time only the last line is needed. It sits in the tray, and "Start at sign-in" is in its menu there. GNOME shows no tray icons
without an extension: keep the terminal open, Ctrl+C stops it. Or run it in the background, now and at every sign-in:

```sh
~/web-commander/start.sh -autostart on
```

`-autostart off` ends that, and `pkill web-volkov` stops the running one. The code for the pairing comes in a notification; GNOME lists
those under the clock.

**Where things are kept.** Settings: in your browser, with a copy on the server, so another browser starts with the same. The copy, the
user menu and the phone's mailbox are in `/var/lib/commander` if that exists and PHP can write it; otherwise the Commander makes a
hidden folder, `.commander-…`, above the website or next to itself. The trash is that of the user PHP runs as
(`~/.local/share/Trash`), or it is in the Commander's folder, or for other disks `.Trash-…` at their top; never inside the website.

**Password.** Change it: F9, Options. Forgot it: upload `commander.php` again. Log out: F10.

**New version.** Upload it over the old one, and choose the password again (with a `commander-login.php` that isn't needed). With a
command line the password stays: `php new/commander.php upgrade /path/of/the/old/commander.php`.

**Removing it.** On the server delete `commander.php`, `commander-login.php` if there is one, and the hidden `.commander-…` folder (or
what is in `/var/lib/commander`). The helper: right click its icon, turn off "Start with Windows" (on Linux "Start at sign-in"), Exit
(without a tray: `start.sh -autostart off` and `pkill web-volkov`), then delete the program (on Linux `~/web-commander`) and its
settings, the folder `%AppData%\web-volkov-commander` (on Linux `~/.config/web-volkov-commander`). It has no installer and leaves
nothing else, only temporary files. The phone's app is uninstalled like any other.

### With a command line

```sh
php commander.php setup                                         # sets the password without the browser
PHP_CLI_SERVER_WORKERS=8 php -S 127.0.0.1:8080 commander.php    # try it on your own computer: http://127.0.0.1:8080
```

Apache and nginx need no special setting: whatever runs a `.php` file is enough.

### Separate files

For development, or if the web server's own login (LDAP, single sign-on) has to guard it. These files have no password of their own, so
**they only read**, run no commands, and show a red lock on the panels, until `config.php` says `const FULL_ACCESS = true;`. Say that
only when the web server asks for a password. Without one don't put them on a server at all: reading is public then, too.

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

## Build

**Packing** the files of `commander/` into one, after you changed something:

```sh
php tools/pack.php                     # dist/commander.php (one file) and dist/commander-install.php
```

The whole program needs PHP and [Go](https://go.dev), and for the phone's app the Android SDK and a JDK. Before packing:

```sh
tools/build-helper.sh                  # helper/dist/: the helper for Windows and Linux, and the server's archive program
ANDROID_HOME=… tools/build-android.sh  # android/dist/: the phone's app (optional)
tools/build-demo.sh                    # dist/demo/: the demo, static files for any web server
```

Without the first of these the pack has no helper, and archives and documents can't be opened on the server. Only the helper, on
Windows: `cd helper`, then `go build -ldflags "-H windowsgui"`.

Tests: `node --test tests/*.test.mjs`, `tests/single.sh`, and `go test ./...` in `helper/`. `node --test tests/browser/*.test.mjs` presses the
keys in a real Chrome (Node 22 or newer, nothing to install); this and `single.sh` try the packed file, so run `php tools/pack.php` first.

Your own builds of the helper can upgrade themselves with your own key: `openssl genpkey -algorithm ed25519`, its public half
in `helper/update.pub`, then `UPDATE_KEY=key.pem tools/sign-update.sh` after building.

## Security

- **The server**: `commander.php` has its own login: a bcrypt hash inside the file, about one guess a second, a signed `HttpOnly`,
  `SameSite=Strict` cookie for 24 hours, and it refuses plain HTTP. It never runs without a password. The separate files rely on the web
  server's password, answer only to the host names in `config.php`, and are read-only by default. Other web pages can't send requests in
  either case. Read-only mode for `commander.php`: F9, Options; the red lock on the panels shows it.
- **Links for others** (only in `commander.php`): a link is 128 random bits, and ends in at most 31 days, or when the password
  changes. The records are in the Commander's own private folder. A download link gives one file, or what is in one directory, only
  as downloads. Of a directory it leaves out the hidden files, the symbolic links and the Commander's own files; but if there are
  programs of a website in it, others can read their source, with the passwords in it. An upload link takes files into one directory,
  up to the limit you choose, and at most 1000. It shows nothing of what is there, and overwrites nothing. The directory can't be
  inside the website, the files get no right to run, and names that a web server would run (`x.php`, `.htaccess`) are changed. What
  strangers send you is still theirs: open it with care.
- **The helper** listens only on 127.0.0.1, and a page gets in only with the code the helper shows. A paired page can
  reach your files and run commands, as you; so pair only with a Commander that is yours. Commands can be turned off in the helper's
  own menu (or with `-commands off`), and then no page can turn them on. It downloads nothing, and accepts only upgrades signed with
  the release key.
- **As administrator**: the helper itself runs without an administrator's rights, always. If you choose "as administrator" for an
  operation, it starts a second copy of itself for that one operation, and the system asks for the password or the permission in its own
  window every time (polkit on Linux, User Account Control on Windows); neither the page nor the helper sees the password. The second
  copy does only that kind of operation (look, copy, move, delete, make directory, attributes, or edit), never commands and nothing on
  the network, and it exits at the end, or after five idle minutes. "Look" is for directories and files that you can't read: it only
  reads, and lasts until those five idle minutes, so that you can walk around with one password. What you can read yourself is still
  read with your own rights. The window shows which operation it is for, and the helper's window lists what was
  done. Did it appear when you didn't ask for anything? Cancel it. The label of a built-in Windows disk is changed by Windows's own
  `label.exe`, with the same permission.
- **SFTP and FTP passwords** never pass through the server. Saved ones are encrypted on Windows (DPAPI), elsewhere only protected by
  the file's permissions. A changed server key gives a warning before any password is sent. FTPS never falls back to FTP.
- **The phone clipboard** is encrypted between your devices; the server forgets it after ten minutes.
- **The demo** has no server: the helper's code runs in the page, on a disk in its memory, and the page is not allowed to connect
  anywhere.
- The Windows programs are not code-signed yet, so Windows warns at the first start, and some virus scanners guess wrong. Every release
  links the scan results; or build it yourself. See the [code signing policy](#code-signing-policy).

Found a hole? Please report it privately: Security, Report a vulnerability.

## Privacy

This program will not transfer any information to other networked systems unless specifically requested by the user or the person
installing or operating it. There is no telemetry, no advertisement and no registration, and nothing is sent to the author.

- **The page** talks only to the server you put it on, and to the helper on your own computer (127.0.0.1). New versions of the helper come
  from your server too.
- **What it keeps**: the settings, with the open and the favorite directories, in your browser, and a copy on your server; the command
  history, the recent directories, the last multi-rename, the temporary panel and the interrupted uploads only in the browser. The helper keeps the paired
  browsers, the list of servers, the phone's connection, and the passwords you asked it to save, on your computer.
- **The helper** connects only to the SFTP, FTPS and FTP servers you open, to adb on your own computer for the files of a phone, and, if you
  have set up the phone clipboard, to your own server: from then on the texts and pictures you copy on the computer (on Windows) go there,
  encrypted, until you pause or disconnect it (F9, Commands).
- **The demo** is on GitHub Pages, so [GitHub's privacy statement](https://docs.github.com/site-policy/privacy-policies/github-general-privacy-statement)
  applies to the visit. What you do in the demo stays in your browser.

## Code signing policy

The Windows programs are **not signed yet**. We plan to ask the [SignPath Foundation](https://signpath.org/), which signs open source
programs for free. Once there is a signature, this is what it will mean:

- **What is signed**: only the two Windows programs of the helper, `web-volkov-commander-helper-windows-*.exe`, and only those that
  [GitHub Actions](.github/workflows/release.yml) built from the source code here, from a version tag. Never one built on somebody's
  own computer.
- **Who decides**: author, reviewer and approver is [tszazados](https://github.com/tszazados). Changes sent by others get in only after a
  review, and the signing of every release is approved by hand.
- **What it does with your data**: see [Privacy](#privacy).

Until then compare the SHA-256 of the file with the one in the notes of the release. A program that carries our name but isn't from here?
Please report it: Security, Report a vulnerability.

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
6.5.438 by Mozilla (Apache 2.0), in `commander/pdf/`. The libraries of the helper: `helper/licenses.txt`. The sunset of the demo:
[Lake Ondozero](https://commons.wikimedia.org/wiki/File:Sunset_over_Lake_Ondozero_from_Laidashari_Island.jpg) by Vsatinet (CC0), cropped.

## License

Copyright (C) 2026 tszazados. [GNU Affero General Public License 3.0](LICENSE): use, change and share it, but whoever gets a changed
version, or uses one over the network, must be able to get its source too.
