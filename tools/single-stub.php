<?php
declare(strict_types=1);

const LOGIN = '                                                                                                                                                                ';

/*
 * tszazados' web commander @VERSION@ in one file. https://github.com/tszazados/web-volkov-commander
 * Author: tszazados (Opus 5.6). Free software, GNU AGPL 3.0.
 *
 * Upload it to a website with PHP 8.1 or newer on Linux, open its address with https:// within half an hour, and choose a password.
 * With a command line "php commander.php setup" does the same; to try it on this computer:
 *   PHP_CLI_SERVER_WORKERS=8 php -S 127.0.0.1:8080 commander.php
 *
 * Whoever logs in can run any command as the web server's user. Without a password it does nothing.
 * The first line keeps the password's hash and the key of the logins: the program writes it, always in the same length.
 * Made by tools/pack.php from the files of commander/. Everything after __halt_compiler() is compressed data.
 */

const LOGIN_WIDTH = 160;
const LOGIN_HOURS = 24;
const LOGIN_COOKIE = 'commander';
const PASSWORD_LENGTH = 12;
/** A new file can get its first password in the browser for this long: later a stranger could be the first to find it. */
const FIRST_START = 30 * 60;
const SINGLE_FILE = '@VERSION@';

/*@LINUX_PACKAGE@*/

/** The files inside: path => [offset, compressed size, size, sha256]. @return array<string, array{int, int, int, string}> */
function singleIndex(): array
{
    static $index = null;
    if ($index === null) {
        $file = fopen(__FILE__, 'rb');
        fseek($file, __COMPILER_HALT_OFFSET__);
        $length = (int) fgets($file);
        $index = json_decode((string) stream_get_contents($file, $length), true, flags: JSON_THROW_ON_ERROR);
        $start = ftell($file);
        foreach ($index as &$entry) {
            $entry[0] += $start;
        }
    }

    return $index;
}

/** The compressed (gzip) form of a file. @param array{int, int, int, string} $entry */
function singleRead(array $entry): string
{
    return (string) file_get_contents(__FILE__, offset: $entry[0], length: $entry[1]);
}

/** A folder only we can write; made if it is missing. */
function privateFolder(string $folder): bool
{
    if (!@is_dir($folder)) {
        @mkdir($folder, 0700);
    }
    clearstatcache();
    $stat = @lstat($folder);

    return $stat && @is_dir($folder) && !is_link($folder) && is_writable($folder) && !($stat['mode'] & 0022);
}

/**
 * Where the settings, the menu file and the phone's mailbox are: /var/lib/commander if the server's owner made it, on a web hosting
 * a hidden folder above the website, or if that is not possible, next to this file. There its name can't be guessed.
 */
function singleConfigDir(): string
{
    static $found = null;
    if ($found !== null) {
        return $found;
    }
    if (privateFolder('/var/lib/commander')) {
        return $found = '/var/lib/commander';
    }
    $site = rtrim((string) ($_SERVER['DOCUMENT_ROOT'] ?? ''), '/');
    $places = array_unique([...($site !== '' && str_starts_with(__DIR__ . '/', "$site/") ? [dirname($site)] : []), __DIR__]);
    foreach ($places as $place) {
        foreach (@glob("$place/.commander-*", GLOB_ONLYDIR) ?: [] as $folder) {
            if (preg_match('/-[0-9a-f]{32}$/D', $folder) && privateFolder($folder)) {
                return $found = $folder;
            }
        }
    }
    foreach ($places as $place) {
        $folder = "$place/.commander-" . bin2hex(random_bytes(16));
        if (@is_writable($place) && privateFolder($folder)) {
            @file_put_contents("$folder/.htaccess", "<IfModule mod_authz_core.c>\nRequire all denied\n</IfModule>\n<IfModule !mod_authz_core.c>\nDeny from all\n</IfModule>\n");

            return $found = $folder;
        }
    }

    return $found = '/var/lib/commander'; // nowhere: the settings stay only in the browser
}

/** The program that opens archives has to be on the disk to run: unpacked at the first use. */
function singleProgram(string $name): string
{
    $entry = singleIndex()[$name] ?? throw new ApiError("This file was packed without $name");
    foreach ([singleConfigDir(), sys_get_temp_dir() . '/commander-' . substr(hash('sha256', __FILE__ . LOGIN_KEY), 0, 16)] as $folder) {
        if (!privateFolder($folder)) {
            continue; // another user could change the program there
        }
        $program = "$folder/server-" . substr($entry[3], 0, 16);
        if (is_file($program) && !is_link($program) && filesize($program) === $entry[2] && hash_file('sha256', $program) === $entry[3]) {
            return $program;
        }
        foreach (glob("$folder/server-*") ?: [] as $old) {
            @unlink($old); // of an earlier version
        }
        $new = "$program." . bin2hex(random_bytes(6));
        if (@file_put_contents($new, gzdecode(singleRead($entry))) === $entry[2] && chmod($new, 0700) && rename($new, $program)) {
            return $program;
        }
        @unlink($new);
    }
    throw new ApiError('Archives and documents need a folder this program can write: ' . singleConfigDir());
}

// ------------------------------------------------------------------ The stored login

/** Instead of the first line, if this program can't write itself: a file next to it, made here and uploaded by the owner. */
function loginFile(): string
{
    return __DIR__ . '/' . basename(__FILE__, '.php') . '-login.php';
}

/** The hash, the key, and "1" if plain HTTP is allowed. Always from the disk: a cached program could still have the old one. */
function storedLogin(): ?string
{
    clearstatcache();
    $first = fn(string $file) => preg_match("/^const LOGIN = '([^'\\n]*)';/m", (string) @file_get_contents($file, length: 1024), $m) ? trim($m[1]) : '';
    foreach ([loginFile(), __FILE__] as $file) {
        $login = is_file($file) ? $first($file) : '';
        if (preg_match('#^\$2y\$\d\d\$[./A-Za-z0-9]{53} [0-9a-f]{64} [01]$#D', $login)) {
            return $login;
        }
    }

    return null;
}

function newLogin(string $password, bool $plain = false): string
{
    return password_hash($password, PASSWORD_BCRYPT, ['cost' => 12]) . ' ' . bin2hex(random_bytes(32)) . ' ' . ($plain ? '1' : '0'); // a new key logs everybody out
}

function loginFileContent(string $login): string
{
    return "<?php\nconst LOGIN = '$login';\n// The login of " . basename(__FILE__) . ". Keep it next to that file, and don't show it to anybody.\n";
}

/** Into the first line of this file: the same length in the same place, nothing else moves. */
function writeIntoItself(string $login): bool
{
    $file = @fopen(__FILE__, 'r+b');
    if (!$file || !preg_match("/^const LOGIN = '([^'\\n]*)';/m", (string) fread($file, 1024), $m, PREG_OFFSET_CAPTURE) || strlen($m[1][0]) !== LOGIN_WIDTH) {
        return false;
    }
    $written = fseek($file, $m[1][1]) === 0 && fwrite($file, str_pad($login, LOGIN_WIDTH)) === LOGIN_WIDTH && fflush($file);
    fclose($file);
    @chmod(__FILE__, 0600); // on a shared server the other customers shouldn't read it; if we are not its owner, nothing happens
    if (function_exists('opcache_invalidate')) {
        @opcache_invalidate(__FILE__, true);
    }

    return $written && storedLogin() === $login;
}

function writeLoginFile(string $login): bool
{
    $done = @file_put_contents(loginFile(), loginFileContent($login)) !== false;
    @chmod(loginFile(), 0600);

    return $done && storedLogin() === $login;
}

function saveLogin(string $login): bool
{
    return is_file(loginFile()) ? writeLoginFile($login) : writeIntoItself($login) || writeLoginFile($login);
}

/** Can the login be saved here? If the file is only protected from writing, and it is ours, that can be helped. */
function canSaveLogin(): bool
{
    if (is_file(loginFile())) {
        return is_writable(loginFile());
    }
    if (!is_writable(__FILE__) && !@chmod(__FILE__, (fileperms(__FILE__) & 0777) | 0200) && function_exists('exec')) {
        @exec('chmod u+w ' . escapeshellarg(__FILE__) . ' 2>/dev/null');
    }
    clearstatcache();

    return is_writable(__FILE__) || is_writable(__DIR__);
}

/** Seconds left for the first password; the upload sets the time of the file, a visitor can't. */
function firstStartLeft(): int
{
    clearstatcache();

    return max((int) filectime(__FILE__), (int) filemtime(__FILE__)) + FIRST_START - time();
}

// ------------------------------------------------------------------ Login

function loginSecure(): bool
{
    return !in_array(strtolower($_SERVER['HTTPS'] ?? ''), ['', 'off'], true) || ($_SERVER['HTTP_X_FORWARDED_PROTO'] ?? '') === 'https'
        || ($_SERVER['REQUEST_SCHEME'] ?? '') === 'https' || ($_SERVER['SERVER_PORT'] ?? '') === '443';
}

function loginToken(int $expires): string
{
    return $expires . '-' . hash_hmac('sha256', "login $expires", LOGIN_KEY . LOGIN_HASH);
}

function loggedIn(): bool
{
    $token = $_COOKIE[LOGIN_COOKIE] ?? '';
    $expires = is_string($token) ? (int) $token : 0;

    return $expires > time() && hash_equals(loginToken($expires), $token);
}

function loginCookie(string $value, int $expires, string $home): void
{
    setcookie(LOGIN_COOKIE, $value, ['expires' => $expires, 'path' => $home, 'secure' => loginSecure(), 'httponly' => true, 'samesite' => 'Strict']);
}

/** @param array<string, string> $fields the password fields: name => label @param list<string> $notes under the form */
function loginPage(string $message, int $status, array $fields = [], string $button = 'Login', string $error = '', array $notes = []): never
{
    $form = '';
    foreach ($fields as $name => $label) {
        $kind = $name === 'password' ? 'current-password' : 'new-password';
        $focus = $form === '' ? ' autofocus' : '';
        $form .= '    <label>' . htmlspecialchars($label) . " <input type=\"password\" name=\"$name\" autocomplete=\"$kind\"$focus required></label>\n";
    }
    $form = $form === '' ? '' : "  <form method=\"post\">\n$form    <button>" . htmlspecialchars($button) . "</button>\n  </form>\n";
    $error = $error === '' ? '' : '  <p class="error">' . htmlspecialchars($error) . "</p>\n";
    $notes = implode('', array_map(fn(string $note) => '  <p>' . htmlspecialchars($note) . "</p>\n", $notes));
    simplePage("$error  <p>" . htmlspecialchars($message) . "</p>\n$form$notes", $status);
}

/** A page without the Commander: the login, and what the links show. @param string $content HTML @param string $program its JavaScript */
function simplePage(string $content, int $status, string $program = ''): never
{
    http_response_code($status);
    header('Content-Type: text/html; charset=utf-8');
    $script = $program === '' ? '' : "<script type=\"module\" src=\"?f=$program\"></script>\n";
    $allowed = $program === '' ? '' : " script-src 'self'; connect-src 'self';";
    header("Content-Security-Policy: default-src 'none';$allowed style-src 'unsafe-inline'; form-action 'self'; frame-ancestors 'none'; base-uri 'none'");
    echo <<<HTML
        <!DOCTYPE html>
        <html lang="en">
        <head>
          <meta charset="UTF-8">
          <title>tszazados' web commander</title>
          <meta name="viewport" content="width=device-width,initial-scale=1">
          <meta name="robots" content="noindex">
          <style>
            body { background: #0000a8; color: #5ff; font: 16px/1.5 monospace; margin: 0; min-height: 100vh; display: grid; place-items: center; }
            main { background: #a8a8a8; color: #000; padding: 1.5em 2em; max-width: 34em; box-shadow: 1em 1em 0 #000; overflow-wrap: anywhere; }
            h1 { font-size: 1em; }
            label { display: block; margin-bottom: .6em; }
            input { display: block; background: #00a8a8; color: #000; border: 0; padding: .3em .5em; font: inherit; width: 22em; max-width: 90%; }
            button, .button { background: #000; color: #fff; border: 0; padding: .3em 1.2em; font: inherit; text-decoration: none; display: inline-block; }
            .error { background: #a80000; color: #fff; padding: .3em .6em; }
            ul { list-style: none; padding: 0; }
            li { margin-bottom: 1em; }
            a { color: #0000a8; }
            table { width: 100%; }
            td { vertical-align: top; padding: .15em 0; }
            td + td { text-align: right; white-space: nowrap; padding-left: 1.5em; }
            [hidden] { display: none; }
          </style>
          $script</head>
        <body><main>
          <h1>tszazados' web commander</h1>
        $content</main></body></html>

        HTML;
    exit;
}

/** The form must come from this page, and the ones that check a password wait for each other. Returns the lock. @return resource */
function loginRequest()
{
    $host = strtolower($_SERVER['HTTP_HOST'] ?? '');
    $origin = parse_url($_SERVER['HTTP_ORIGIN'] ?? '');
    if (!is_array($origin) || strtolower(($origin['host'] ?? '') . (isset($origin['port']) ? ":{$origin['port']}" : '')) !== $host) {
        loginPage('The request did not come from this page.', 403);
    }
    $lock = fopen(__FILE__, 'rb');
    for ($wait = 0; !flock($lock, LOCK_EX | LOCK_NB); $wait++) {
        if ($wait >= 50) {
            loginPage('Too many logins at once. Try again.', 429);
        }
        usleep(100_000);
    }

    return $lock;
}

function posted(string $name): string
{
    return is_string($_POST[$name] ?? null) ? $_POST[$name] : '';
}

function enter(string $login, string $home): never
{
    [$hash, $key] = explode(' ', $login);
    $expires = time() + LOGIN_HOURS * 3600;
    loginCookie($expires . '-' . hash_hmac('sha256', "login $expires", $key . $hash), $expires, $home);
    header("Location: $home", true, 303);
    exit;
}

/** Wrong passwords wait on one lock: about one guess in a second, however many come at once. */
function login(string $home): never
{
    $lock = loginRequest();
    if (!password_verify(posted('password'), LOGIN_HASH)) {
        sleep(1);
        loginPage('Whoever logs in here can run any command on this server.', 403, ['password' => 'Password'], error: 'Wrong password.');
    }
    enter((string) storedLogin(), $home);
}

/** What is wrong with a new password; "" if nothing. */
function passwordProblem(string $password, string $again): string
{
    return match (true) {
        strlen($password) < PASSWORD_LENGTH || strlen($password) > 72 => 'The password must have ' . PASSWORD_LENGTH . ' to 72 characters: it guards a shell.',
        $password !== $again => 'The two are not the same.',
        default => '',
    };
}

/** The login as a small file to upload next to this one. That proves who the owner is, so it can be asked for at any time. */
function sendLoginFile(string $login): never
{
    header('Content-Type: application/octet-stream');
    header('Content-Disposition: attachment; filename="' . basename(loginFile()) . '"');
    echo loginFileContent($login);
    exit;
}

/** The first start: it asks for a password, and saves it. Without one nothing else works. */
function firstStart(string $home): never
{
    $fields = ['new' => 'New password, at least ' . PASSWORD_LENGTH . ' characters', 'again' => 'Once more'];
    $left = firstStartLeft();
    $direct = $left > 0 && canSaveLogin();
    $error = '';
    if ($_SERVER['REQUEST_METHOD'] === 'POST') {
        $lock = loginRequest();
        if (storedLogin() !== null) { // somebody was faster
            header("Location: $home", true, 303);
            exit;
        }
        $error = passwordProblem(posted('new'), posted('again'));
        if ($error === '') {
            $login = newLogin(posted('new'));
            if ($direct && saveLogin($login)) {
                enter($login, $home);
            }
            sendLoginFile($login);
        }
    }
    $message = 'Choose a password. Whoever knows it can reach every file PHP can, and run commands on this server, so make it a long one.';
    if ($direct) {
        loginPage($message, 200, $fields, 'Start', $error, ['Only its hash is kept, inside ' . basename(__FILE__) . '. For your safety this page works for ' . (int) ceil($left / 60)
            . ' more minutes; after that upload the file again.']);
    }
    $name = basename(loginFile());
    $why = $left > 0 ? basename(__FILE__) . " can't write itself, or into its folder, so it can't save a password."
        : basename(__FILE__) . ' has been here for more than ' . FIRST_START / 60 . ' minutes without a password. By now a stranger could be the first to find it.';
    loginPage($message, 200, $fields, "Download $name", $error ?: $why, [
        ($left > 0 ? 'What to do: ' : 'Either upload it again, and open it right away; or: ') . "choose a password here, and upload the small file you get, $name, into the same folder (with FTP, as you did this one). Then open this page again.",
        ...($left > 0 ? ['Or make ' . basename(__FILE__) . ' writable for PHP, and open this page again.'] : []),
    ]);
}

/** ?f=password, when logged in. */
function changePassword(string $home): never
{
    $error = '';
    if ($_SERVER['REQUEST_METHOD'] === 'POST') {
        $lock = loginRequest();
        if (!password_verify(posted('password'), LOGIN_HASH)) {
            sleep(1);
            $error = 'Wrong password.';
        }
        $error = $error ?: passwordProblem(posted('new'), posted('again'));
        if ($error === '') {
            $login = newLogin(posted('new'), LOGIN_PLAIN_HTTP);
            if (canSaveLogin() && saveLogin($login)) {
                enter($login, $home);
            }
            sendLoginFile($login);
        }
    }
    loginPage('Changing the password logs out every browser but this one.', 200,
        ['password' => 'Present password', 'new' => 'New password, at least ' . PASSWORD_LENGTH . ' characters', 'again' => 'Once more'], 'Change', $error,
        canSaveLogin() ? [] : [basename(__FILE__) . " can't write itself: you will get the file " . basename(loginFile()) . ' to upload next to it.']);
}

// ------------------------------------------------------------------ Command line: setup

function setupPrompt(string $question, bool $secret = false): string
{
    fwrite(STDOUT, $question);
    $hide = $secret && stream_isatty(STDIN) && PHP_OS_FAMILY !== 'Windows';
    if ($hide) {
        shell_exec('stty -echo < /dev/tty');
    }
    $answer = rtrim((string) fgets(STDIN), "\r\n");
    if ($hide) {
        shell_exec('stty echo < /dev/tty');
        fwrite(STDOUT, "\n");
    }

    return $answer;
}

/** @param list<string> $arguments */
function setupProgram(array $arguments): never
{
    $fail = function (string $text, int $code = 1): never {
        fwrite(STDERR, "$text\n");
        exit($code);
    };
    $command = $arguments[1] ?? '';
    if ($command === 'upgrade') {
        $old = realpath($arguments[2] ?? '') ?: $fail("Usage: php {$arguments[0]} upgrade <the file in use>");
        $first = preg_match("/^const LOGIN = '([^'\\n]*)';/m", (string) file_get_contents($old, length: 1024), $m) ? trim($m[1]) : '';
        if ($first === '' && !is_file(dirname($old) . '/' . basename($old, '.php') . '-login.php')) {
            $fail("There is no password in $old");
        }
        $new = "$old.new";
        $content = (string) preg_replace_callback("/^const LOGIN = '[^'\\n]*';/m", fn() => "const LOGIN = '" . str_pad($first, LOGIN_WIDTH) . "';", (string) file_get_contents(__FILE__), 1);
        $ready = $content !== '' && file_put_contents($new, '') !== false && chmod($new, fileperms($old) & 0777)
            && (fileowner($new) === fileowner($old) || (chown($new, (int) fileowner($old)) && chgrp($new, (int) filegroup($old))))
            && file_put_contents($new, $content) === strlen($content) && rename($new, $old);
        if (!$ready) {
            @unlink($new);
            $fail("Can't write $old");
        }
        echo "$old is now " . SINGLE_FILE . ", with the password it had.\n";
        exit(0);
    }
    if ($command !== 'setup') {
        $fail("tszazados' web commander " . SINGLE_FILE . "\n\n"
            . "  php {$arguments[0]} setup               sets the password\n"
            . "  php {$arguments[0]} upgrade <old file>  replaces an older version, and keeps its password\n"
            . "  PHP_CLI_SERVER_WORKERS=8 php -S 127.0.0.1:8080 {$arguments[0]}      try it on this computer\n\n"
            . 'Or upload it to a website, and open its address: it asks for a password there too.', 2);
    }
    $password = setupPrompt('Password, at least ' . PASSWORD_LENGTH . ' characters: ', true);
    if ($problem = passwordProblem($password, $password)) {
        $fail($problem);
    }
    if ($problem = passwordProblem($password, setupPrompt('Once more: ', true))) {
        $fail($problem);
    }
    $plain = strtolower(setupPrompt('Allow it without HTTPS too? Others on the network could read the password. [y/N] ')) === 'y';
    if (!saveLogin(newLogin($password, $plain))) {
        $fail("Can't write " . __FILE__);
    }
    echo "Done. The file is ready to use.\n";
    exit(0);
}

// ------------------------------------------------------------------ Links for others

/**
 * A file its owner shared for a while: get/<id> is a page about it, get/<id>/file is the file. Nobody logs in here, so it gives
 * only what the record of the link names. The page also keeps the chat programs' link previews from downloading the file.
 */
function sharedFile(string $path): never
{
    header('X-Robots-Tag: noindex');
    [, $id, $what] = explode('/', $path, 3) + ['', '', ''];
    $link = in_array($what, ['', 'file', 'zip'], true) ? sharedLink($id) : null;
    if ($link && $link['kind'] === 'folder') {
        givePage($link, $what);
    }
    try {
        $file = $link && $link['kind'] === 'download' && $what !== 'zip' ? openFile($link['path']) : null;
    } catch (ApiError) {
        $file = null;
    }
    if (!$file) {
        simplePage("  <p>This download link has expired, or the file is not there any more.</p>\n", 404);
    }
    $name = basename($link['path']);
    if ($what === 'file') {
        sendShared($file, $id, $name);
        exit;
    }
    $about = readableSize(fstat($file)['size']) . ', until ' . gmdate('Y-m-d H:i', $link['expires']) . ' UTC';
    simplePage('  <p><b>' . htmlspecialchars($name, ENT_QUOTES | ENT_SUBSTITUTE) . "</b></p>\n  <p>$about</p>\n  <p><a class=\"button\" href=\"?f=get/$id/file\">Download</a></p>\n", 200);
}

function readableSize(int $size): string
{
    $unit = $size > 0 ? min(4, (int) floor(log($size, 1024))) : 0;

    return round($size / 1024 ** $unit, $unit ? 1 : 0) . ' ' . ['bytes', 'KB', 'MB', 'GB', 'TB'][$unit];
}

/**
 * A directory shared for a while: get/<id> shows what is in it, get/<id>/file is one of its files, get/<id>/zip is all of it; the
 * path parameter is the place inside. What strangers may see of a directory is decided in give.php.
 * @param array{id: string, path: string, expires: int} $link
 */
function givePage(array $link, string $what): never
{
    noTimeLimit();
    setting('memory_limit', '1G');
    $id = $link['id'];
    $items = [];
    try {
        $inside = param('path');
        $folder = givenFolder($link['path']);
        $place = givenPlace($folder, $inside);
        if ($place !== null && $what === 'file') {
            sendShared(openFile($place), $id, basename($place));
            exit;
        }
        $whole = $place !== null && is_dir($place) && givenTree($place, basename($place) . '/', $items);
        if ($what === 'zip' && $whole) {
            sendZip($items, $id, basename($place));
            exit;
        }
    } catch (ApiError) {
        $place = null;
    }
    if ($place === null || !is_dir($place) || $what !== '') {
        simplePage("  <p>This download link has expired, or what you look for is not there any more.</p>\n", 404);
    }
    $text = fn(string $name): string => htmlspecialchars($name, ENT_QUOTES | ENT_SUBSTITUTE);
    $address = fn(string $what, string $path): string => "?f=get/$id$what" . ($path === '' ? '' : '&amp;path=' . rawurlencode($path));
    $names = [basename($folder), ...($inside === '' ? [] : explode('/', $inside))];
    $title = $text((string) array_pop($names));
    foreach (array_reverse($names, true) as $i => $name) {
        $title = "<a href=\"{$address('', implode('/', array_slice($names, 1, $i)))}\">{$text($name)}</a> / $title";
    }
    $rows = '';
    foreach (givenItems($place) as ['name' => $name, 'dir' => $dir, 'size' => $size]) {
        $path = ltrim("$inside/$name", '/');
        $rows .= "    <tr><td><a href=\"{$address($dir ? '' : '/file', $path)}\">" . $text($name) . ($dir ? '/' : '') . '</a></td><td>' . ($dir ? '' : readableSize($size)) . "</td></tr>\n";
    }
    $files = count(array_filter($items, fn(array $item) => !$item['dir']));
    $size = readableSize(array_sum(array_column($items, 'size')));
    $about = ($whole ? $files . ($files === 1 ? ' file, ' : ' files, ') . "$size, " : '') . 'until ' . gmdate('Y-m-d H:i', $link['expires']) . ' UTC';
    $all = match (true) {
        !$whole => '  <p>There are too many files in it for one zip. Open its directories one by one.</p>',
        $rows === '' => '  <p>There is nothing in it.</p>',
        default => "  <p><a class=\"button\" href=\"{$address('/zip', $inside)}\">Download all in a zip</a></p>",
    };
    simplePage("  <p><b>$title</b></p>\n  <p>$about</p>\n$all\n  <table>\n$rows  </table>\n", 200);
}

/**
 * A directory others may upload into for a while: put/<id> is the page, and its program sends the files to put/<id>/part. Nobody
 * logs in here: they learn the name of the directory and what became of their own files, nothing else.
 */
function receivePage(string $path): never
{
    header('X-Robots-Tag: noindex');
    [, $id, $what] = explode('/', $path, 3) + ['', '', ''];
    if ($what !== '') {
        header('Content-Type: application/json; charset=utf-8');
        try {
            if (!in_array($what, ['part', 'state', 'cancel'], true) || ($_SERVER['REQUEST_METHOD'] ?? '') !== 'POST' || ($_SERVER['HTTP_X_COMMANDER'] ?? '') !== '1') {
                throw new Refused('Invalid request');
            }
            noTimeLimit();
            $answer = receive($id, $what, param('token'), $what === 'part' ? requestBody() : null);
        } catch (Refused $e) {
            $answer = ['error' => $e->getMessage()];
        } catch (ApiError) { // it may name a directory of the server
            $answer = ['error' => 'The server could not save the file'];
        }
        http_response_code(isset($answer['error']) ? 400 : 200);
        exit(json_encode($answer, JSON_THROW_ON_ERROR));
    }
    $link = sharedLink($id);
    try {
        $folder = $link && $link['kind'] === 'upload' && !serverReadOnly() ? receivingFolder($link['path']) : null;
    } catch (ApiError) {
        $folder = null;
    }
    if ($folder === null) {
        simplePage("  <p>This upload link has expired, or it receives nothing now.</p>\n", 404);
    }
    $name = htmlspecialchars(basename($folder), ENT_QUOTES | ENT_SUBSTITUTE);
    $about = 'At most ' . readableSize(max(0, $link['limit'] - $link['bytes'])) . ', until ' . gmdate('Y-m-d H:i', $link['expires']) . ' UTC. What has arrived can not be seen or changed from here.';
    simplePage("  <p>Send files to <b>$name</b></p>\n  <p>$about</p>\n"
        . "  <p><button id=\"choose\" disabled>Choose files</button> or drop them here</p>\n  <input id=\"input\" type=\"file\" multiple hidden>\n"
        . "  <ul id=\"files\" data-address=\"?f=put/$id\"></ul>\n  <noscript><p class=\"error\">This page needs JavaScript.</p></noscript>\n", 200, 'put/page.js');
}

// ------------------------------------------------------------------ The web page

/** What is in the file: with this in its address the browser may keep it, since a new version has another address. */
function fileVersion(string $path): string
{
    return substr(singleIndex()[$path][3] ?? '', 0, 12);
}

function sendBody(string $data): never
{
    setting('zlib.output_compression', '0');
    header('Content-Length: ' . strlen($data));
    if (($_SERVER['REQUEST_METHOD'] ?? '') !== 'HEAD') {
        echo $data;
    }
    exit;
}

/** The Linux package; the compressed files go into it as they are, since a gzip may have several parts after each other. */
function linuxPackage(): ?string
{
    $package = $gap = '';
    foreach (LINUX_PACKAGE_FILES as $name => $path) {
        $entry = singleIndex()[$path] ?? null;
        if ($entry === null) {
            return null; // packed without it
        }
        $package .= gzencode($gap . tarHeader($name, $entry[2], (int) filemtime(__FILE__))) . singleRead($entry);
        $gap = tarGap($entry[2]);
    }

    return $package . gzencode($gap . str_repeat("\0", 1024));
}

/** @param array<string, string> $changes in the text of the file */
function singleFile(string $path, array $changes = []): never
{
    $types = ['html' => 'text/html; charset=utf-8', 'js' => 'text/javascript; charset=utf-8', 'css' => 'text/css; charset=utf-8', 'txt' => 'text/plain; charset=utf-8',
        'woff2' => 'font/woff2', 'wasm' => 'application/wasm', 'apk' => 'application/vnd.android.package-archive'];
    $entry = singleIndex()[$path] ?? null;
    if ($path === LINUX_PACKAGE && ($package = linuxPackage()) !== null) {
        header('Content-Disposition: attachment; filename="' . basename($path) . '"');
        header('Content-Type: application/octet-stream');
        header('Cache-Control: no-cache');
        sendBody($package);
    }
    if ($entry === null) {
        http_response_code(404);
        exit;
    }
    $tag = '"' . substr($entry[3], 0, 32) . '"';
    if (preg_match('#^helper/.*-(windows|linux)-|\.apk$#', $path)) { // the address would name the file commander.php
        header('Content-Disposition: attachment; filename="' . basename($path) . '"');
    }
    header('Content-Type: ' . ($types[strtolower(pathinfo($path, PATHINFO_EXTENSION))] ?? 'application/octet-stream'));
    header('Cache-Control: ' . (($_GET['v'] ?? '') === fileVersion($path) ? 'private, max-age=31536000, immutable' : 'no-cache'));
    header("ETag: $tag");
    header('Vary: Accept-Encoding');
    if (str_contains($_SERVER['HTTP_IF_NONE_MATCH'] ?? '', trim($tag, '"'))) {
        http_response_code(304);
        exit;
    }
    $data = singleRead($entry);
    if (!$changes && str_contains($_SERVER['HTTP_ACCEPT_ENCODING'] ?? '', 'gzip') && !str_starts_with($path, 'helper/')) {
        header('Content-Encoding: gzip');
    } else {
        $data = strtr((string) gzdecode($data), $changes);
    }
    sendBody($data);
}

/**
 * The page. Its files are reached as commander.php?f=js/main.js, because every web server can pass that to PHP without being set up for it.
 * The modules import each other by their names; the import map says where those are. They are also listed one by one, so that
 * the browser asks for all of them at once, and not only when it finds their names in each other.
 */
function singlePage(string $address): never
{
    header('Content-Type: text/html; charset=utf-8');
    header("Content-Security-Policy: frame-ancestors 'none'; base-uri 'none'");
    $modules = [];
    $preload = '';
    foreach (array_keys(singleIndex()) as $path) {
        if (str_starts_with($path, 'js/') && str_ends_with($path, '.js')) {
            $query = "?f=$path&v=" . fileVersion($path);
            $modules['./' . substr($path, 3)] = $address . $query;
            if ($path !== 'js/pdf.js') { // that one is only needed for a PDF
                $preload .= '  <link rel="modulepreload" href="' . htmlspecialchars($query) . "\">\n";
            }
        }
    }
    $map = json_encode(['imports' => $modules], JSON_THROW_ON_ERROR | JSON_HEX_TAG | JSON_HEX_AMP | JSON_UNESCAPED_SLASHES);
    $broken = 'The browser could not load the program. It needs a current Chrome, Edge, Firefox or Safari.';
    echo strtr((string) gzdecode(singleRead(singleIndex()['index.html'])), [
        '<html lang="hu">' => '<html lang="hu" data-files="?f=">',
        'href="style.css"' => 'href="?f=style.css"',
        '<script type="module" src="js/main.js"' => "<script type=\"importmap\">$map</script>\n$preload"
            . '  <script type="module" src="?f=js/main.js&amp;v=' . fileVersion('js/main.js') . "\" onerror=\"document.body.style.color = '#fff'; document.body.textContent = this.dataset.broken\" data-broken=\"$broken\"",
    ]);
    exit;
}

/** What is asked for: commander.php?f=js/main.js. The phone may use commander.php/clip/ too, if the web server passes it. */
function askedPath(string $script): string
{
    $asked = $_GET['f'] ?? null;
    if (!is_string($asked)) {
        $address = (string) parse_url('http://x' . ($_SERVER['REQUEST_URI'] ?? '/'), PHP_URL_PATH);

        return str_starts_with($address, "$script/") ? ltrim(rawurldecode(substr($address, strlen($script))), '/') : '';
    }
    if (str_contains($asked, '?')) { // the phone and the helper put box.php?a=wait after the address of the mailbox
        [$asked, $more] = explode('?', $asked, 2);
        parse_str($more, $parameters);
        $_GET = $parameters + $_GET;
    }

    return $asked;
}

function singleMain(): void
{
    hideWarnings();
    $script = PHP_SAPI === 'cli-server' ? '' : $_SERVER['SCRIPT_NAME'];
    $address = (string) parse_url('http://x' . ($_SERVER['REQUEST_URI'] ?? '/'), PHP_URL_PATH);
    $folder = $script === '' ? '/' : substr($script, 0, (int) strrpos($script, '/') + 1);
    $home = rawurldecode($address) === $folder ? $address : ($script ?: '/'); // if it is the index of its folder, the login is valid there
    $path = askedPath($script);

    header('X-Content-Type-Options: nosniff');
    header('X-Frame-Options: DENY');
    header('Referrer-Policy: same-origin'); // with no-referrer the login form would have no Origin
    header('Cache-Control: no-store');
    if (PHP_OS_FAMILY === 'Windows') {
        loginPage('This server runs Windows. The Commander needs a server with Linux or another Unix; Windows is fine for the computer you use it from.', 503);
    }
    $here = in_array($_SERVER['REMOTE_ADDR'] ?? '', ['127.0.0.1', '::1'], true) && preg_match('/^(localhost|127\.0\.0\.1|\[::1\])(:\d+)?$/i', $_SERVER['HTTP_HOST'] ?? '');
    $login = storedLogin();
    if (!loginSecure() && !$here && !($login !== null && str_ends_with($login, ' 1')) && !str_starts_with($path, 'clip/')) {
        loginPage('Open this page with https:// at the beginning of its address, so that nobody on the way can read the password. '
            . 'If that does not work, turn on HTTPS (SSL) for the website first; most providers give it for free.', 403);
    }
    if ($login === null) {
        $path === '' ? firstStart($home) : loginPage('No password is set yet.', 503);
    }
    [$hash, $key, $plain] = explode(' ', $login);
    define('LOGIN_HASH', $hash);
    define('LOGIN_KEY', $key);
    define('LOGIN_PLAIN_HTTP', $plain === '1');
    // The phone can't log in; its mailbox has its own keys, runs nothing and gives access to no files.
    if ($path === 'clip/box.php') {
        clipBox();
        exit;
    }
    if (str_starts_with($path, 'clip/')) {
        $relative = isset($_GET['f']) ? ['href="page.css"' => 'href="?f=clip/page.css"', 'src="page.js"' => 'src="?f=clip/page.js"', 'href="web-commander.apk"' => 'href="?f=clip/web-commander.apk"'] : [];
        $path === 'clip/' ? singleFile('clip/index.html', $relative) : singleFile($path);
    }
    if (str_starts_with($path, 'get/')) {
        sharedFile($path);
    }
    if ($path === 'put/page.js' || $path === 'js/connection.js') { // the program of that page
        singleFile($path);
    }
    if (str_starts_with($path, 'put/')) {
        receivePage($path);
    }
    if (!loggedIn()) {
        if ($path !== '') {
            http_response_code(401);
            header('Content-Type: application/json; charset=utf-8');
            exit('{"error":"The login has expired; reload the page"}');
        }
        if ($_SERVER['REQUEST_METHOD'] === 'POST') {
            login($home);
        }
        loginPage('Whoever logs in here can run any command on this server.', 200, ['password' => 'Password']);
    }
    if ($path === 'api.php') {
        define('ALLOWED_HOSTS', [preg_replace('/:\d+$/', '', strtolower($_SERVER['HTTP_HOST'] ?? ''))]); // the cookie belongs to this name
        api();
        exit;
    }
    if ($path === 'logout') {
        foreach (array_unique([$home, $folder, $script ?: '/']) as $place) {
            loginCookie('', 1, $place);
        }
        header("Location: $home", true, 303);
        exit;
    }
    if ($path === 'password') {
        changePassword($home);
    }
    $path === '' ? singlePage((string) parse_url('http://x' . ($_SERVER['REQUEST_URI'] ?? '/'), PHP_URL_PATH)) : singleFile($path);
}

// ------------------------------------------------------------------ The Commander

/*@CODE@*/

PHP_SAPI === 'cli' ? setupProgram($argv) : singleMain();
__halt_compiler();
