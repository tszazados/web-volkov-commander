// @ts-check
import { closeOutside } from "./mouse.js";
import { clamp, printCentered } from "./text.js";
import { NAME, VERSION } from "./version.js";
/**
 * F1: a súgó görgethető ablakban (VCHELP.INC színei). A **csillagok** közti rész kiemelt.
 * @typedef {import("./screen.js").Screen} Screen
 */

const SOURCE_URL = "https://github.com/tszazados/web-volkov-commander";
const WINDOW = 0x30;
const BOLD = 0x3f;
const TITLE = 0x3e;

const TEXT = `
**tszazados' web commander**: a web based Volkov Commander. It works on the
files of the server; everything runs with the rights of the web server's user.
Author: tszazados (Opus 5.6)

Free software under the GNU AGPL 3.0 license. The source code is on GitHub:
  https://github.com/tszazados/web-volkov-commander    (**G** opens it)

**Panels**
  Tab            Other panel                 Insert        Select / unselect
  Enter          Enter a directory           Gray + - *    Select, unselect, invert group
  Ctrl+PgUp      Parent directory            Gray /        Restore the selection
  Alt+letter     Quick search in the panel   Ctrl+R        Re-read the panel
  Ctrl+F1, F2    Left / right panel on/off   Ctrl+O        Both panels on/off
  Ctrl+P         Other panel on/off          Ctrl+U        Swap panels
  Ctrl+L         Info panel                  Ctrl+Q        Quick view
  Ctrl+F         Filter (file mask)          Ctrl+B        All files below
  Ctrl+D         Favorite directories        Ctrl+Up       New tab (see below)
  Alt+F1, F2     Drive (mounted filesystems) Alt+F9        Screen size
  Alt+F10        Directory tree              Alt+F6        Directory sizes
  Alt+F12        Recent directories          Ctrl+G        Command on each file
  Shift+F11      More characters on the screen: 1.5 times, twice, and back
  Space          Size of the directory under the cursor, and down (when nothing
                 is typed; otherwise it is a space in the command line)

  The top line tells where the panel is: it begins with the name or the address
  of the server. pc: is this computer, net:name a network connection (SFTP,
  FTPS, FTP) or a phone, L: a local folder.

**Views of a panel** (F9, Left and Right)
  Brief          Three columns of names      Full          Name, size, date, time
  Medium         Two columns, longer names   Permissions   Name, size, rights, owner
  In Permissions the rights are like rwxr-xr-x, the owner is user:group. On
  Windows there are the letters of read-only, hidden, system and archive.
  Clicking on the title of a column sorts by it (name, size, date, time).

**Look for a command** (Shift twice, or Ctrl+F9, or F9, Menu Search)
  Type some letters of what you want: "color", "sort size", "zip". It looks
  through the menus of F9, and the commands that have only a key. The row tells
  the menu, the letter there (yellow) and the keys. Enter does it. Faint ones
  can't be used at the moment. It opens from the menu too.

**Keys** (F9, Options, keyBoard)
  Every command can have another key, or more than one: Enter changes a key,
  Ins adds one more, Del takes it off, Backspace brings the original ones back.
  The menus show the first one. Hold down Shift, Ctrl or Alt, and the bottom
  line shows what the F keys do with it. Some commands are there a second time,
  or have only that key:
    Shift+F7   All files below (Ctrl+B)    Ctrl+F3   Quick view (Ctrl+Q)
    Shift+F10  Configuration               Ctrl+F7   Find duplicates
    Shift+F12  Compare directories         Ctrl+F11  Colors
    Alt+F11    Hidden files on/off         Ctrl+F12  Favorites (Ctrl+D)

**Quick search** (Alt+letter, then go on typing)
  Up, Down steps between the files found, Enter opens one. In its window:
    Ctrl+A  anywhere: the text can be anywhere in the name, not only at its
            beginning; names that begin with it still come first
    Ctrl+S  filter panel: only the matching files are listed
  A click on them does the same, and both are remembered. Esc closes the search
  and shows every file again. Any other key works on the filtered list: Gray +
  selects, F5 copies from it. Then Esc brings the other files back.

**Favorite directories** (Ctrl+F12, or Ctrl+D when nothing is typed)
  Enter goes to one, or press the number before it. Ins adds the directory of
  the panel, Del removes one, F4 renames it, F6 moves it up. They can be on
  any drive, network connection or in an archive.

**Recent directories** (Alt+F12)
  The last hundred directories opened, the newest at the bottom. The cursor
  stands on the previous one, so Alt+F12, Enter goes back there. Del takes one
  off the list. Only this browser remembers them.

**Read-only**
  A red lock before the path: the files of the server can only be read, and it
  runs no commands. F9, Options turns it on and off. The version made of
  separate files is always so, unless its config.php says otherwise.

**Tabs**
  A panel can have up to nine directories open. They are listed in its top
  line as soon as there are two of them.
    Ctrl+Up           New tab: the directory under the cursor, or on a file
                      the same directory once more
    Ctrl+Left, Right  Previous, next tab      Ctrl+1 ... 9  That tab
    Ctrl+Down         Close the tab
  A click opens a tab, the middle button closes it. Selected files stay
  selected, and the tabs are there the next time too. If you don't need them:
  F9, Options, directorY tabs.

**Mouse**
  Click          Move the cursor there       Double click  Open, as Enter does
  Right click    Select / unselect; hold it down to do so with several files
  Wheel          Move or scroll              Click on Name, Size, Date  Sort
                 (in the other panel it only scrolls the list)
  The top line opens the menu, the bottom line works as the F keys. In the
  editor drag to select, double click selects a word. A click beside a list,
  the menu or this help closes it.

**Files**
  F3  View        F4  Edit         Shift+F4  Edit a new file   F5  Copy
  F6  Rename or move   F8  Delete (to the trash, or permanently)
  Shift+F6  Rename the file in its place in the panel; if more files are
  selected, Multi-rename opens
  Ctrl+F5, Ctrl+F6, Ctrl+F8  Copy, rename, delete only the file under the
  cursor, even if others are selected
  Ctrl+M  Rename many files at once
  F7  Make directory   F12  Synchronize the directories of the two panels
  Ctrl+A  Attributes: permissions (on Windows read-only, hidden, system and
  archive) and modification time. [?] differs on the files, and stays so.
  Enter on a file runs it if it is executable, or the command of its
  extension in the extension file (F9, Commands).

**Trash** (Shift+F8)
  F8 asks: "move to Trash" can be undone, "Delete permanently" can't. The
  window lists what is in the trash of the server and of this computer: Enter
  restores a file to its old place, Ins selects more of them, Del deletes them
  for good, E empties the trash. On this computer it is the Recycle Bin of
  Windows, or the trash of the Linux desktop. The trash takes up space until
  it is emptied. Archives, local folders (L:), network connections and some
  drives have none: there F8 deletes permanently, after asking. If you never
  want the trash, turn it off in Configuration (F9, Options).

**Multi-rename** (Ctrl+M, or Shift+F6 if more files are selected)
  The new name is made of signs and your own text; the list shows the result.
  [N] name   [N2-5] its 2nd to 5th letter   [N-3-] its last three letters
  [E] extension   [P] directory's name   [C] counter   [C10+5:3] 010, 015, 020
  [YMD] [Y-M-D] [hms] date and time of the file   [xYMD] when a photo was taken
  Find and Replace work on the name so made. Red names are wrong or taken:
  nothing starts until they are corrected. "as Text" opens the names in the
  editor, one in each line. "unDo" gives the old names of the last one back.
  "saVed" keeps your templates: Ins saves the present one, Enter uses one.

**Find file** (Alt+F7)
  "More options": size, date, what to leave out, how deep, regular expression.
  "Containing" looks into the text of docx, xlsx, pptx, odt, ods, odp files too.
  "to Panel" puts the files found into the panel, where they can be selected,
  viewed, copied, deleted and renamed together. There Ctrl+PgUp goes to the
  directory of the file, Enter on .. back to where the search started.
  "Background" lets it go on while you work, or search for something else. What
  it has found gets a tab of its own at the end; until then Shift+F2, Enter
  shows it again. "new Tab" does the same with a search that is ready.
  "search in Archives too" looks into zip, 7z, rar, tar and similar files, also
  into those inside them, but not into documents (docx) and programs (apk).
  Locked ones are skipped, unless you have already given their password.
  "saVed" keeps your searches: Ins saves the present one, Enter fills it in.

**Temporary panel** (F9, Commands; = in the drive list)
  Collects files from any number of places: directories, drives, network
  connections, archives. F5 or F6 from the other panel only puts them on the
  list; the files stay where they are. From here they can be copied, moved,
  renamed, packed and viewed together. F8 asks whether to remove them only from
  the list or to delete the files. Ctrl+PgUp goes to the directory of the file,
  Enter on .. leaves the panel. The browser remembers the list.

**All files below** (Ctrl+B or Shift+F7)
  Shows the files of all subdirectories in one panel. Ctrl+B again goes back,
  Ctrl+R lists them again. At most 50 000 files are shown.

**Find duplicates** (Ctrl+F7)
  Finds the files whose whole content is the same, whatever their names are.
  Empty files and links don't count. In the panel every second group has another
  color. "select Copies" (F9, Files) selects all but one of each group: the
  newest, the oldest or the one with the shortest path stays. F8 warns when
  every copy of a file is selected.

**Clipboard**
  Ctrl+C  Copy the selected files    Ctrl+X  Cut (move)    Ctrl+V  Paste here
  Works between panels, drives and Commander windows, and files copied in
  Explorer (or another file manager) can be pasted here, also a screenshot.
  With the helper on Windows the files can be pasted into Explorer too; those
  that are not on this computer are downloaded first, up to 20 MB by itself,
  above that with Files / copy files For Explorer.
  Ctrl+Ins  Copy the names; Files / copy full paThs. Shift+Ins pastes into the
  command line. Ctrl+V does too when something is already typed there.

**Phone clipboard** (Android, F9, Commands)
  What you copy on the computer appears on the phone; what you share to the app
  on the phone, or send with its quick settings tile, can be pasted on the
  computer. The first time, scan the code shown with the phone's camera.
  It goes encrypted, through the Commander's server.

**Command line**
  Enter          Run the command             Ctrl+C        Stop it (twice: kill)
  Ctrl+E, Ctrl+X Previous / next command*    Alt+F8        History
  Ctrl+Enter     Insert the file name        Ctrl+Y, Esc   Clear the line
  PgUp, PgDn     Scroll the output when the panels are off (Ctrl+O)
  * Ctrl+X only while the command line is not empty; otherwise it cuts files.

**Local folders** (Chrome, Edge)
  In the drive list (Alt+F1, F2) the server's drives are numbered from 0.
  "Add local folder" (or Insert) adds a folder of the computer running this
  browser as drive L:, then M:, N:, O:, P:. Copying or moving between a local
  folder and the server is upload and download. Del in the drive list
  removes a local folder from the list; the folder itself stays.
  They can't run commands or change attributes.
  Files and folders dragged from the desktop onto a panel are copied into
  that panel's directory.

**This computer** (the helper program)
  "This computer" in the drive list offers a small program for Windows and
  Linux (also F9, Commands, download helper program). While it runs, every
  drive of this computer is in the list, with paths starting with pc:/. The
  first time, type the code from its notification (GNOME lists those under the
  clock). It sits in the system tray: click its icon for its messages, right
  click to exit. It has the rights of the user who started it. Where those aren't
  enough (/opt, /etc, Program Files), the error window of copy, move, rename,
  delete, make directory, attributes and the editor offers "as administrator".
  Then this computer asks for the password or the permission in its own window,
  once for each operation; the Commander never sees the password. What is made
  in the system's directories belongs to the administrator, in yours to you.
  Directories and files that only an administrator can read (/root) open the
  same way, with Enter and F3. That permission is for reading only, and it is
  good for all of them until nothing is read for five minutes.
  On Linux unpack and start the download in a terminal:
    mkdir -p ~/web-commander && cd ~/web-commander &&
    tar -xzf "$(xdg-user-dir DOWNLOAD)"/web-*-helper-linux.tar.gz &&
    ~/web-commander/start.sh
  Next time only the last line is needed. Where the desktop has no tray (GNOME
  without an extension) keep the terminal open, Ctrl+C stops the program.
  To run it in the background instead, now and at every sign-in:
    ~/web-commander/start.sh -autostart on
  "-autostart off" ends that, and "pkill web-volkov" stops the running one.
  Commands typed in its directories run on this computer (on Windows in cmd),
  and Enter opens a file with its own program. The window of the program lists
  every command. To forbid them: right click the icon (Windows may hide it behind
  the ^ arrow), "Allow commands from the Commander", or start it once with
  "-commands off". No page can turn them on again.
  In its directories Memory info (Alt+F5) and the Info panel (Ctrl+L) tell
  about this computer, not about the server.
  Volume label (F9, Commands) changes the label of a Windows drive. For the
  built-in disks Windows asks for an administrator's permission.

**Archives** (zip, 7z, rar, iso, tar, gz, bz2, xz, zst, on the server and through the helper)
  Enter opens an archive like a directory; Ctrl+PgUp leaves it. Ctrl+PgDn also
  opens the files that are archives inside, like docx, epub or apk. You can view
  and copy files out of every kind. Zip and tar (also .tar.gz, .tar.xz, .tar.zst)
  can be changed too: copy into them, delete, rename, edit. Shift+F5 packs the
  selected files into a new or an existing archive. 7z and rar can be changed too
  if 7-Zip or WinRAR is installed where the archive is. When a password is
  needed, you are asked for it; it is forgotten when this page is closed.
  Shift+F5 can also protect a new zip (AES-256), 7z or rar with a password.

**Network connections** (SFTP, FTPS, FTP, through the helper program)
  "Network connections" in the drive list keeps a list of servers:
  Ins New, F4 Edit, Del Remove, - Disconnect, Enter Connect. Paths look like
  net:name/var/www. The helper program connects from this computer, so the
  password never goes to the Commander's server. The first time a server
  shows its key or certificate; if it changes later, you are warned. A
  password is saved only if you ask for it (on Windows encrypted for your
  user). Plain FTP sends it unencrypted; choose FTPS or SFTP if you can.

**Android phone** (ADB, through the helper program)
  A phone connected to this computer is in the drive list, with paths like
  net:adb-Pixel_6/sdcard: its pictures, downloads and documents, and what
  else Android shows to a computer. "Android phone (ADB)" starts adb, and
  tells what is missing. It needs Android 8 or newer, USB debugging turned on
  in the phone's Developer options (tap the build number seven times in About
  phone), and Google's adb: the platform-tools folder next to the helper
  program, or the android-tools package on Linux. The first time, the phone
  asks whether to trust this computer.

**Execute on each file** (Ctrl+G)
  Runs a command on every selected file, one after the other: "gzip", or
  "convert !.! !.png". !.! is the name of the file, ! the name without
  extension, !\\ the directory, !! a "!". Without a name in the command the name
  goes to its end. Ctrl+C stops it, the files left over too. Ctrl+O shows what
  the commands have written.

**Colors** (Ctrl+F11)
  Blue is the original. The list shows each one at once: Enter keeps it, Esc
  goes back to the previous one. The output of the commands stays as it is.
  The names of the files are colored by their type: directories, programs,
  archives, pictures with music and videos, and the hidden and leftover files
  (.bak, .tmp, ~) are faint. Turn it off: F9, Options, Highlight files.

**Other**
  F1 Help   F2 User menu   F9 Menu   F10 Quit   F11 Full screen
    Alt+F5 Memory   Alt+F7 Find file
  The setup is saved by itself in the browser and on the server, where a new
  browser finds it. With Options / auto save setUp off, only Shift+F9 saves it.
  Options / read-only serveR: nothing can be changed on the server, and no
  command runs there. It is for everyone who uses this Commander.
  Ctrl+Q on a directory counts its files and size, on an image it shows the
  picture, on a PDF the pages, on a document (docx, xlsx...) its text. Tab goes
  there: PgUp, PgDn, arrows, Home, End move in it, like the mouse wheel.

**Viewer (F3)**
  F2  Wrap / unwrap      F4, Enter  Hex / text      F7  Search
  Shift+F7  Next         Ctrl+Left, Right  40 columns     Esc, F10  Quit
  An image is shown as a picture: arrows, PgUp, PgDn  Previous / next image,
  F4  As text. Options / View images, videos... turns all of these off.
  A PDF is shown in pages: PgUp, PgDn, arrows  Move, Left, Right  Page,
  Home, End  First / last page, F5  Go to page, F2  Whole page / full width,
  + -  Zoom, F7, Shift+F7  Search, F4  As text.
  Of a docx, xlsx, pptx, odt, ods or odp file the text is shown, the tables in
  columns; F4  The file itself. In local folders (L:) this doesn't work.
  Videos and music (mp4, webm, mp3, ogg, flac, wav...) are played: Space  Pause,
  Left, Right  5 seconds, Up, Down  Volume, M  Mute, Home  Beginning, PgUp, PgDn
  Previous / next one; click on the line at the bottom to jump. Avi, wmv and the
  like can't be played by the browser, some mkv and mov files neither.

**Editor (F4)**
  F2, Ctrl+S  Save       Shift+F2  Save as          Shift+F10  Save and quit
  F7, Ctrl+F  Search     Shift+F7  Next             Ctrl+H  Replace
  Esc, F10    Quit       Insert  Insert / overwrite mode
  Shift+arrows select; Ctrl+C, Ctrl+X, Ctrl+V clipboard; Ctrl+A select all
  Alt+Shift+arrows (or Alt and the mouse) select columns, also past the end of
  the lines. What you type then goes into every line; Del, Backspace and the
  clipboard work on the columns, and copied columns are pasted as columns.
  Ctrl+Z, Ctrl+U  Undo   Ctrl+Shift+Z  Redo
  Ctrl+Y  Delete line    Ctrl+K  Delete to end of line
  Ctrl+T  Delete word    Ctrl+W, Ctrl+Backspace  Delete word to the left
  Ctrl+Left, Right  Word   Ctrl+Home, End  Beginning / end of the file
  The editor keeps the encoding (UTF-8 or windows-1250) and the line ends.

**Colored source code** (viewer and editor)
  PHP, JavaScript, TypeScript, JSON, HTML, XML, CSS, SQL, shell, Python, ini
  and YAML files are colored: keywords, texts, numbers, names and comments.
  The name of the file decides, or its first line (#!/bin/sh, <?php). It is
  only a quick look at each line, so it can be wrong; the file isn't touched.
  In the viewer files up to 1 MB are colored. Turn it off: F9, Options,
  Configuration, hiGhlight syntax.

**Synchronize directories** (F9, Commands)
  Compares the directories of the two panels, on any two places: the server,
  this computer, a network connection, an archive. Then a list shows what would
  happen to each file; it can be changed line by line before the start.
    Both ways           Missing and newer files are copied to the other side.
    To the right, left  Only that side changes; its newer files stay.
    Exact copy          Newer files are overwritten too, the rest is deleted.
  Nothing is deleted without the exact copy or your Del in the list, and the
  list of deletions is shown first; these files don't go to the trash. What
  can't be read is never touched.

**Links for others** (Ctrl+K)
  An address for others, which works without logging in for an hour, a day, a
  week or 30 days. It goes to the clipboard. On a file: they can download it.
  On a directory there are two kinds:
    Download  They see what is in it and below it, and can download the files
              one by one, or all of it in a zip. Always what is there at that
              time. Hidden files (.name), symbolic links and the Commander's own
              files are left out. If it has programs of a website in it, others
              can read their source, with the passwords in it.
    Upload    They can upload files into it, as many as you allow (100 MB to
              100 GB). They don't see what is there, and nothing is overwritten:
              a file whose name is taken gets a number. Programs of a web server
              (php and the like) get a harmless name, and a directory of the
              website can't have an upload link.
  Only for what is on the server. The Links button, or Ctrl+K on the ".." line,
  shows the ones that still work and how much they were used; Del ends one.
  Choosing a new password ends them all. Only commander.php can do this, the
  separate files can't.

**Background jobs** (Shift+F2)
  Copying, moving, packing, deleting and synchronizing can go on in the
  background while you do something else.
    [ in Background ]  In the window of F5, F6 and Shift+F5 (F2 does the same)
                       it puts the work at the end of the queue. What is in the
                       queue goes one after the other.
    in Background      In the window of a running one: it goes on there.
  The end of the command line shows how far it is. When it has a question (a
  file exists, there was an error, a password is needed), it doesn't pop up: it
  turns red there and waits, and so does the queue. Click on it or press
  Shift+F2, then Enter to answer. Del stops a job. The page must stay open
  until they are ready.
  Searches (Alt+F7, Find duplicates) don't stand in the queue: three of them can
  go on beside the other jobs. Enter shows what they have found so far.

**Lost connection**
  When the connection breaks during a copy between this computer and the
  server, or with a network connection, the Commander waits for it, and goes on
  where it stopped. Esc ends it. After ten minutes it asks: Retry goes on, too.
  If the page was closed meanwhile, copy the same file to the same place again
  within a day, and only the rest is sent. In a directory with many files F12,
  Synchronize copies only those that are missing.

**Compare two files** (Shift+F3)
  Shows the two files side by side, from any two places. Select them in one
  panel, or put the cursor on one of them: the other panel gives the file with
  the same name, or if it has none, the one under its cursor. In the window of
  Synchronize directories F3 compares the two files of the line.
    F8, Enter, Space  Next difference     F7, Backspace  The previous one
    F2                Spaces don't count  Left, Right    Scroll long lines
    F5  Copy the marked difference to the right      F6  ...to the left
    F4  Undo          F9  Save
  Copying goes on to the next difference; a click marks another one. Nothing
  is written before you save, and quitting asks. The file keeps its own
  encoding and line ends.
  Yellow lines have changed, their differing parts are marked; red ones are
  only on the left, green ones only on the right. The right edge shows where
  the differences are, click on it to go there. Of files that are not text the
  bytes are compared.

**Checksums** (F9, Files)
  Show checksums computes the SHA-256 of the selected files, also of those in
  the selected directories, anywhere: on the server, in an archive, on this
  computer or over the network (there the whole file is read through it).
  Enter copies one to the clipboard; Save writes them into a file, in the form
  of the sha256sum program.
  With the cursor on such a file (name.sha256, SHA256SUMS) the same command
  checks the files listed in it, and shows which ones differ or are missing.

**Keyboard** (F9, Options)
  Every key of the panels, the viewer and the editor can be changed; commands
  that have no key can get one. The keys of the windows, the arrows, Enter and
  Esc stay as they are. This help shows the original keys.
  The browser keeps Ctrl+N, Ctrl+T and Ctrl+W for itself.

**User menu (F2)** and **extension file**
  Both are text files in the Commander's own directory on the server; edit
  them from the Commands menu. In the commands:
    !.!  the file name        !   the name without extension
    !\\   the current directory    !@  the selected files    !!  a "!"
  User menu, one entry:            Extension file, one line per extension:
    D: Disk usage of the directory   txt: less !.!
       du -sh !\\                     png jpg: file !.!

**Screen saver**
  After the delay set in Configuration (F9, Options) the stars come out.
  Any key or mouse movement brings the screen back.
`.trim().split("\n");

const INTRO = TEXT.indexOf("**Panels**");

export class Help {
  #top = 0;
  #height = 10;
  #done;
  #placeLink;
  #text;

  /** @param {() => void} done @param {(url: string, x: number, y: number, width: number) => void} placeLink a látható hivatkozás helye @param {{ context: import("./keys.js").Context, label: string, key: string }[]} changed az átállított billentyűk */
  constructor(done, placeLink, changed) {
    this.#text = TEXT;
    if (changed.length) { // a bevezető után
      const own = ["**Your own keys**", ...changed.map(({ context, label, key }) => `  ${key.padEnd(16)} ${label}${context === "panel" ? "" : ` (${context})`}`), ""];
      this.#text = [...TEXT.slice(0, INTRO), ...own, ...TEXT.slice(INTRO)];
    }
    this.#done = done;
    this.#placeLink = placeLink;
  }

  get hasCursor() {
    return false;
  }

  /** @param {string} key */
  key(key) {
    const max = Math.max(0, this.#text.length - this.#height);
    const moves = /** @type {Record<string, number>} */ ({
      ArrowUp: -1, ArrowDown: 1, PageUp: -this.#height, PageDown: this.#height, Home: -Infinity, End: Infinity,
    });
    if (key.toLowerCase() === "g") open(SOURCE_URL, "_blank", "noopener");
    else if (key in moves) this.#top = clamp(this.#top + moves[key], 0, max);
    else if (key === "Escape" || key === "F10" || key === "F1" || key === "Enter") this.#done();
  }

  /** @param {Screen} screen */
  draw(screen) {
    const width = Math.min(screen.cols - 4, 96);
    const height = Math.min(screen.rows - 2, this.#text.length + 4);
    const x = Math.floor((screen.cols - width) / 2);
    const y = Math.floor((screen.rows - height) / 2);
    this.#height = height - 4;
    this.#top = clamp(this.#top, 0, Math.max(0, this.#text.length - this.#height));
    closeOutside(screen, x, y, width, height);
    screen.zone(x, y, width, height, (mouse) => {
      if (mouse.kind === "wheel") this.#top = clamp(this.#top + mouse.wheel, 0, Math.max(0, this.#text.length - this.#height));
      return "";
    });
    screen.attr(WINDOW);
    screen.fill(x, y, width, height, " ");
    screen.printAt(x + 1, y, `╔${"═".repeat(width - 4)}╗`);
    for (let row = 1; row < height - 1; row++) {
      screen.printAt(x + 1, y + row, "║");
      screen.printAt(x + width - 2, y + row, "║");
    }
    screen.printAt(x + 1, y + height - 1, `╚${"═".repeat(width - 4)}╝`);
    for (let row = 1; row <= height; row++) screen.shadow(x + width, y + row, 2);
    screen.shadow(x + 2, y + height, width);
    screen.attr(TITLE);
    printCentered(screen, x + width / 2, y, ` Help: ${NAME} ${VERSION} `);
    this.#text.slice(this.#top, this.#top + this.#height).forEach((line, i) => {
      const at = line.indexOf(SOURCE_URL);
      if (at >= 0) this.#placeLink(SOURCE_URL, x + 3 + at, y + 2 + i, SOURCE_URL.length);
      let column = x + 3;
      line.split("**").forEach((part, n) => {
        screen.attr(n % 2 ? BOLD : WINDOW);
        screen.printAt(column, y + 2 + i, part.slice(0, Math.max(0, x + width - 3 - column)));
        column += part.length;
      });
    });
    screen.attr(WINDOW);
    const shown = `${this.#top + 1}-${Math.min(this.#text.length, this.#top + this.#height)} / ${this.#text.length}`;
    screen.printAt(x + width - shown.length - 4, y + height - 1, ` ${shown} `);
  }
}
