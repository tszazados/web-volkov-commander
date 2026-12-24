<?php
declare(strict_types=1);

/*
 * tszazados' web commander installer, version @VERSION@.
 *
 * From the command line:  php commander-install.php <target folder> <host name>[,<host name>...]
 * From a browser:         put it in a password-protected folder and open it; it installs into a folder
 *                         next to itself, which inherits that protection.
 *
 * The Commander runs shell commands as the web server's user, so it must never be reachable without a
 * password. The files follow the __halt_compiler() call at the end of this program, compressed.
 */

const INSTALLER_VERSION = '@VERSION@';

final class InstallError extends RuntimeException
{
}

/**
 * Unpacks into a temporary stream (on disk if it is large), so PHP's usual memory limit is enough.
 * @return array{0: array{version: string, files: list<array{path: string, size: int, exec: bool}>}, 1: resource}
 */
function payload(): array
{
    $source = fopen(__FILE__, 'rb');
    $data = fopen('php://temp', 'w+b');
    $inflate = inflate_init(ZLIB_ENCODING_RAW);
    if (!$source || !$data || !$inflate || fseek($source, __COMPILER_HALT_OFFSET__) !== 0) {
        throw new InstallError("Can't read the installer");
    }
    while (inflate_get_status($inflate) !== ZLIB_STREAM_END && ($part = (string) fread($source, 1 << 16)) !== '') {
        $unpacked = @inflate_add($inflate, $part);
        if ($unpacked === false) {
            break;
        }
        if (fwrite($data, $unpacked) !== strlen($unpacked)) {
            throw new InstallError("Can't write into the temporary folder " . sys_get_temp_dir());
        }
    }
    rewind($data);
    $header = inflate_get_status($inflate) === ZLIB_STREAM_END ? json_decode((string) fgets($data), true) : null;
    if (!is_array($header)) {
        throw new InstallError('The installer is damaged; download it again');
    }

    return [$header, $data];
}

/**
 * Unpacks the files; an existing config.php is kept, so this also upgrades.
 * @param list<string> $hosts @return array{0: int, 1: bool} the number of files, and whether config.php was kept
 */
function install(string $target, array $hosts): array
{
    [$header, $data] = payload();
    if (!is_dir($target) && !@mkdir($target, 0755, true)) {
        throw new InstallError("Can't create $target: " . (error_get_last()['message'] ?? 'unknown error'));
    }
    foreach ($header['files'] as $file) {
        $path = $file['path'];
        if (!preg_match('#^(?:[\w.-]+/)*[\w.-]+$#', $path) || str_contains("/$path/", '/../')) {
            throw new InstallError("Invalid path in the installer: $path");
        }
        $full = "$target/$path";
        if (!is_dir(dirname($full)) && !@mkdir(dirname($full), 0755, true)) {
            throw new InstallError("Can't create " . dirname($full));
        }
        $new = "$full.new"; // a running program can't be overwritten, only replaced
        $output = @fopen($new, 'wb');
        if (!$output || stream_copy_to_stream($data, $output, $file['size']) !== $file['size'] || !fclose($output)
            || !@chmod($new, $file['exec'] ? 0755 : 0644) || !@rename($new, $full)) {
            $reason = error_get_last()['message'] ?? 'unknown error';
            @unlink($new);
            throw new InstallError("Can't write $full: $reason");
        }
    }

    $config = "$target/config.php";
    $kept = is_file($config);
    if (!$kept) {
        $list = implode(', ', array_map(fn(string $host) => var_export($host, true), $hosts));
        if (@file_put_contents($config, "<?php\n// The host names the Commander is reached by.\nconst ALLOWED_HOSTS = [$list];\n") === false) {
            throw new InstallError("Can't write $config");
        }
    }

    return [count($header['files']), $kept];
}

/** @return list<string> */
function hostList(string $text): array
{
    $hosts = array_values(array_filter(array_map(fn(string $host) => strtolower(trim($host)), preg_split('/[\s,]+/', $text) ?: [])));
    foreach ($hosts as $host) {
        if (!preg_match('/^[a-z0-9.:\[\]-]+$/', $host)) {
            throw new InstallError("Invalid host name: $host");
        }
    }
    if (!$hosts) {
        throw new InstallError('Give at least one host name');
    }

    return $hosts;
}

// ------------------------------------------------------------------ Command line

if (PHP_SAPI === 'cli') {
    if ($argc < 3) {
        fwrite(STDERR, "tszazados' web commander installer " . INSTALLER_VERSION . "\n"
            . "Usage: php {$argv[0]} <target folder> <host name>[,<host name>...]\n"
            . "Example: php {$argv[0]} /var/www/commander example.com\n");
        exit(2);
    }
    try {
        [$count, $kept] = install(rtrim($argv[1], '/'), hostList($argv[2]));
        echo "Installed $count files into {$argv[1]}" . ($kept ? " (config.php kept)" : '') . ".\n"
            . "Protect the folder with a password before opening it, for example with Apache:\n\n"
            . "  Alias \"/commander\" \"{$argv[1]}\"\n"
            . "  <Directory \"{$argv[1]}\">\n"
            . "      AuthType Basic\n      AuthName \"Commander\"\n"
            . "      AuthUserFile /etc/httpd/commander.htpasswd\n      Require valid-user\n"
            . "  </Directory>\n\n"
            . "Only if you want the phone clipboard, let the phone reach this one folder without the password:\n\n"
            . "  <Directory \"{$argv[1]}/clip\">\n      AuthType None\n      Require all granted\n  </Directory>\n\n"
            . "  htpasswd -cB /etc/httpd/commander.htpasswd <user>\n";
    } catch (InstallError $error) {
        fwrite(STDERR, $error->getMessage() . "\n");
        exit(1);
    }
    exit(0);
}

// ------------------------------------------------------------------ Browser

header('Content-Type: text/html; charset=utf-8');
header('X-Frame-Options: DENY');
header('Cache-Control: no-store');
$h = fn(string $text) => htmlspecialchars($text, ENT_QUOTES);
$user = $_SERVER['REMOTE_USER'] ?? $_SERVER['PHP_AUTH_USER'] ?? $_SERVER['REDIRECT_REMOTE_USER'] ?? '';
$host = (string) preg_replace('/:\d+$/', '', strtolower((string) ($_SERVER['HTTP_HOST'] ?? '')));
$message = '';
$done = '';

if ($user === '') {
    $message = 'This installer only runs from a password-protected folder, because the Commander it installs '
        . 'can run any command on this server. Protect this folder (for example with Apache basic authentication), '
        . 'or install from the command line: php ' . basename(__FILE__) . ' &lt;folder&gt; &lt;host name&gt;';
} elseif (($_SERVER['REQUEST_METHOD'] ?? '') === 'POST') {
    try {
        // Only this page may send the form.
        $origin = (string) parse_url((string) ($_SERVER['HTTP_ORIGIN'] ?? ''), PHP_URL_HOST);
        if ($origin === '' || strtolower($origin) !== $host) {
            throw new InstallError('The request did not come from this page');
        }
        $folder = (string) ($_POST['folder'] ?? '');
        if (!preg_match('/^[\w-][\w.-]*$/', $folder)) {
            throw new InstallError('The folder name may contain only letters, digits, ".", "_" and "-"');
        }
        [$count, $kept] = install(__DIR__ . "/$folder", hostList((string) ($_POST['hosts'] ?? '')));
        $removed = isset($_POST['remove']) && @unlink(__FILE__);
        $done = "Installed $count files into " . $h($folder) . ($kept ? ' (config.php kept)' : '') . '.'
            . ($removed ? ' The installer has removed itself.' : ' Delete this installer now.')
            . ' <a href="' . $h(rawurlencode($folder)) . '/">Open the Commander</a>';
    } catch (InstallError $error) {
        $message = $h($error->getMessage());
    }
}
?>
<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8">
  <title>tszazados&#039; web commander installer</title>
  <style>
    body { background: #0000a8; color: #55ffff; font: 16px/1.5 monospace; max-width: 46em; margin: 2em auto; padding: 0 1em; }
    h1 { color: #ffff55; font-size: 1.2em; }
    input[type=text] { width: 100%; background: #00a8a8; color: #000; border: 0; padding: .3em; font: inherit; }
    button { background: #a8a8a8; color: #000; border: 0; padding: .3em 1.5em; font: inherit; cursor: pointer; }
    .error { background: #a80000; color: #fff; padding: .5em; }
    a { color: #ffff55; }
  </style>
</head>
<body>
  <h1>tszazados&#039; web commander installer <?= $h(INSTALLER_VERSION) ?></h1>
  <?php if ($done !== ''): ?>
    <p><?= $done ?></p>
  <?php else: ?>
    <?php if ($message !== ''): ?><p class="error"><?= $message ?></p><?php endif ?>
    <?php if ($user !== ''): ?>
      <form method="post">
        <p>Folder (next to this installer; an existing one is upgraded, its config.php is kept):<br>
          <input type="text" name="folder" value="<?= $h((string) ($_POST['folder'] ?? 'commander')) ?>"></p>
        <p>Host names the Commander is reached by (comma separated):<br>
          <input type="text" name="hosts" value="<?= $h((string) ($_POST['hosts'] ?? $host)) ?>"></p>
        <p><label><input type="checkbox" name="remove" checked> Delete this installer afterwards</label></p>
        <p><button>Install</button></p>
      </form>
    <?php endif ?>
  <?php endif ?>
</body>
</html>
<?php
__halt_compiler();