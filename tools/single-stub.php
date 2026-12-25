<?php
declare(strict_types=1);

/*
 * tszazados' web commander @VERSION@ in one file. https://github.com/tszazados/web-volkov-commander
 * Author: tszazados (Opus 5.6). Free software, GNU AGPL 3.0.
 *
 *   1. php commander.php setup          asks for a password, and writes its hash into this file
 *   2. copy the file to a web server with PHP 8.3 or newer, and open it; or try it on this computer:
 *      PHP_CLI_SERVER_WORKERS=8 php -S 127.0.0.1:8080 commander.php
 *
 * Whoever logs in can run any command as the web server's user. Without a password it does nothing.
 * Made by tools/pack.php from the files of commander/. Everything after __halt_compiler() is compressed data.
 */

// Written by "php commander.php setup".
const LOGIN_HASH = '';
const LOGIN_KEY = '';
const LOGIN_PLAIN_HTTP = false;

const SINGLE_FILE = '@VERSION@';
const LOGIN_HOURS = 24;
const LOGIN_COOKIE = 'commander';
const PASSWORD_LENGTH = 12;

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

/** The program that opens archives has to be on the disk to run: unpacked at the first use, into a folder only we can write. */
function singleProgram(string $name): string
{
    $entry = singleIndex()[$name] ?? throw new ApiError("This file was packed without $name");
    $folders = [CONFIG_DIR, sys_get_temp_dir() . '/commander-' . substr(hash('sha256', __FILE__ . LOGIN_KEY), 0, 16)];
    foreach ($folders as $folder) {
        if (!is_dir($folder)) {
            @mkdir($folder, 0700, true);
        }
        clearstatcache();
        $stat = @lstat($folder);
        if (!$stat || is_link($folder) || !is_writable($folder) || ($stat['mode'] & 0022)) {
            continue; // another user could change the program there
        }
        $program = "$folder/server-" . substr($entry[3], 0, 16);
        if (is_file($program) && !is_link($program) && filesize($program) === $entry[2] && hash_file('sha256', $program) === $entry[3]) {
            return $program;
        }
        $new = "$program." . bin2hex(random_bytes(6));
        if (@file_put_contents($new, gzdecode(singleRead($entry))) === $entry[2] && chmod($new, 0700) && rename($new, $program)) {
            return $program;
        }
        @unlink($new);
    }
    throw new ApiError('Archives and documents need a folder this program can write: ' . CONFIG_DIR);
}

// ------------------------------------------------------------------ Login

function loginSecure(): bool
{
    return ($_SERVER['HTTPS'] ?? 'off') !== 'off' || ($_SERVER['HTTP_X_FORWARDED_PROTO'] ?? '') === 'https';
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

function loginPage(string $message, int $status, bool $form = true): never
{
    http_response_code($status);
    header('Content-Type: text/html; charset=utf-8');
    header("Content-Security-Policy: default-src 'none'; style-src 'unsafe-inline'; form-action 'self'; frame-ancestors 'none'; base-uri 'none'");
    $message = htmlspecialchars($message);
    echo <<<HTML
        <!DOCTYPE html>
        <html lang="en">
        <head>
          <meta charset="UTF-8">
          <title>tszazados' web commander</title>
          <meta name="viewport" content="width=device-width,initial-scale=1">
          <style>
            body { background: #0000a8; color: #5ff; font: 16px/1.5 monospace; margin: 0; min-height: 100vh; display: grid; place-items: center; }
            main { background: #a8a8a8; color: #000; padding: 1.5em 2em; max-width: 34em; box-shadow: 1em 1em 0 #000; }
            input { background: #00a8a8; color: #000; border: 0; padding: .3em .5em; font: inherit; width: 18em; max-width: 60vw; }
            button { background: #000; color: #fff; border: 0; padding: .3em 1.2em; font: inherit; }
          </style>
        </head>
        <body><main>
          <p>tszazados' web commander</p>
          <p>$message</p>

        HTML;
    if ($form) {
        echo '  <form method="post"><input type="password" name="password" autocomplete="current-password" aria-label="Password" autofocus required> <button>Login</button></form>', "\n";
    }
    echo "</main></body></html>\n";
    exit;
}

/** Wrong passwords wait for each other, on one lock: about one guess in a second, however many come at once. */
function login(string $password, string $home): never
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
    if (!password_verify($password, LOGIN_HASH)) {
        sleep(1);
        loginPage('Wrong password.', 403);
    }
    $expires = time() + LOGIN_HOURS * 3600;
    loginCookie(loginToken($expires), $expires, $home);
    header("Location: $home", true, 303);
    exit;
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
    if (($arguments[1] ?? '') !== 'setup') {
        fwrite(STDERR, "tszazados' web commander " . SINGLE_FILE . "\n\n"
            . "  php {$arguments[0]} setup      set the password, first\n"
            . "  PHP_CLI_SERVER_WORKERS=8 php -S 127.0.0.1:8080 {$arguments[0]}      try it on this computer\n\n"
            . "Or copy it to a web server with PHP, after the setup.\n");
        exit(2);
    }
    $password = setupPrompt('Password, at least ' . PASSWORD_LENGTH . ' characters: ', true);
    if (strlen($password) < PASSWORD_LENGTH || strlen($password) > 72) {
        fwrite(STDERR, 'The password must have ' . PASSWORD_LENGTH . " to 72 characters: it guards a shell.\n");
        exit(1);
    }
    if (setupPrompt('Once more: ', true) !== $password) {
        fwrite(STDERR, "The two are not the same.\n");
        exit(1);
    }
    $plain = strtolower(setupPrompt('Allow it without HTTPS too? Others on the network could read the password. [y/N] ')) === 'y';
    $content = (string) file_get_contents(__FILE__);
    $values = [
        'LOGIN_HASH' => password_hash($password, PASSWORD_BCRYPT, ['cost' => 12]),
        'LOGIN_KEY' => bin2hex(random_bytes(32)), // a new key also logs everybody out
        'LOGIN_PLAIN_HTTP' => $plain,
    ];
    foreach ($values as $name => $value) {
        $line = "const $name = " . var_export($value, true) . ';';
        $content = preg_replace_callback("/^const $name = [^\\n]*;$/m", fn() => $line, $content, 1, $count);
        if ($content === null || $count !== 1) {
            fwrite(STDERR, "This file is damaged; download it again.\n");
            exit(1);
        }
    }
    $new = __FILE__ . '.new';
    if (file_put_contents($new, $content) !== strlen($content) || !chmod($new, fileperms(__FILE__) & 0777) || !rename($new, __FILE__)) {
        @unlink($new);
        fwrite(STDERR, "Can't write " . __FILE__ . "\n");
        exit(1);
    }
    echo "Done. The file is ready to use.\n";
    exit(0);
}

// ------------------------------------------------------------------ The web page

function singleFile(string $path): never
{
    $types = ['html' => 'text/html; charset=utf-8', 'js' => 'text/javascript; charset=utf-8', 'css' => 'text/css; charset=utf-8', 'txt' => 'text/plain; charset=utf-8',
        'woff2' => 'font/woff2', 'wasm' => 'application/wasm', 'apk' => 'application/vnd.android.package-archive'];
    $entry = singleIndex()[$path] ?? null;
    if ($entry === null) {
        http_response_code(404);
        exit;
    }
    $tag = '"' . substr($entry[3], 0, 32) . '"';
    header('Content-Type: ' . ($types[strtolower(pathinfo($path, PATHINFO_EXTENSION))] ?? 'application/octet-stream'));
    header('Cache-Control: no-cache');
    header("ETag: $tag");
    header('Vary: Accept-Encoding');
    if (str_contains($_SERVER['HTTP_IF_NONE_MATCH'] ?? '', trim($tag, '"'))) {
        http_response_code(304);
        exit;
    }
    ini_set('zlib.output_compression', '0');
    $data = singleRead($entry);
    if (str_contains($_SERVER['HTTP_ACCEPT_ENCODING'] ?? '', 'gzip') && !str_starts_with($path, 'helper/')) {
        header('Content-Encoding: gzip');
    } else {
        $data = gzdecode($data);
    }
    header('Content-Length: ' . strlen($data));
    if (($_SERVER['REQUEST_METHOD'] ?? '') !== 'HEAD') {
        echo $data;
    }
    exit;
}

function singlePage(string $base): never
{
    header('Content-Type: text/html; charset=utf-8');
    header("Content-Security-Policy: frame-ancestors 'none'");
    $page = (string) gzdecode(singleRead(singleIndex()['index.html']));
    $address = htmlspecialchars($base);
    $broken = 'The web server doesn&#039;t pass the addresses under ' . $address . ' to PHP. With nginx use: location ~ \.php(/|$)';
    // The files are reached as commander.php/js/main.js: the base makes every relative address such.
    echo str_replace(['<meta charset="UTF-8">', '<script type="module"'],
        ["<meta charset=\"UTF-8\">\n  <base href=\"$address\">", "<script type=\"module\" onerror=\"document.body.style.color = '#fff'; document.body.textContent = this.dataset.broken\" data-broken=\"$broken\""], $page);
    exit;
}

function singleMain(): void
{
    // Its own address, then what is asked of it: /tools/commander.php/js/main.js
    $address = (string) parse_url('http://x' . ($_SERVER['REQUEST_URI'] ?? '/'), PHP_URL_PATH);
    $script = PHP_SAPI === 'cli-server' ? '' : $_SERVER['SCRIPT_NAME'];
    $home = $script ?: '/';
    $path = ltrim(rawurldecode(str_starts_with($address, $script) ? substr($address, strlen($script)) : ''), '/');

    header('X-Content-Type-Options: nosniff');
    header('X-Frame-Options: DENY');
    header('Referrer-Policy: same-origin'); // with no-referrer the login form would have no Origin
    if (LOGIN_HASH === '' || LOGIN_KEY === '') {
        loginPage('No password is set yet. In the folder of this file run: php ' . basename(__FILE__) . ' setup', 503, false);
    }
    // The phone can't log in; its mailbox has its own keys, runs nothing and gives access to no files.
    if ($path === 'clip/box.php') {
        clipBox();
        exit;
    }
    if (str_starts_with($path, 'clip/')) {
        singleFile($path === 'clip/' ? 'clip/index.html' : $path);
    }
    $here = in_array($_SERVER['REMOTE_ADDR'] ?? '', ['127.0.0.1', '::1'], true) && preg_match('/^(localhost|127\.0\.0\.1|\[::1\])(:\d+)?$/i', $_SERVER['HTTP_HOST'] ?? '');
    if (!loginSecure() && !LOGIN_PLAIN_HTTP && !$here) {
        loginPage('Open this page with https://, so that nobody on the way can read the password.', 403, false);
    }
    header('Cache-Control: no-store');
    if (!loggedIn()) {
        if ($path !== '') {
            http_response_code(401);
            header('Content-Type: application/json; charset=utf-8');
            exit('{"error":"The login has expired; reload the page"}');
        }
        if ($_SERVER['REQUEST_METHOD'] === 'POST') {
            login(is_string($_POST['password'] ?? null) ? $_POST['password'] : '', $home);
        }
        loginPage('Whoever logs in here can run any command on this server.', 200);
    }
    if ($path === 'api.php') {
        define('ALLOWED_HOSTS', [preg_replace('/:\d+$/', '', strtolower($_SERVER['HTTP_HOST'] ?? ''))]); // the cookie belongs to this name
        api();
        exit;
    }
    if ($path === 'logout') {
        loginCookie('', 1, $home);
        header("Location: $home", true, 303);
        exit;
    }
    $path === '' ? singlePage("$script/") : singleFile($path);
}

// ------------------------------------------------------------------ The Commander

/*@CODE@*/

PHP_SAPI === 'cli' ? setupProgram($argv) : singleMain();
__halt_compiler();
