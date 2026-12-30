<?php
declare(strict_types=1);

/*
 * tszazados' web commander installer, version @VERSION@.
 *
 *   php commander-install.php <target folder> <host name>[,<host name>...]
 *
 * The Commander runs shell commands as the web server's user, so it must never be reachable without a
 * password. The files follow the __halt_compiler() call at the end of this program, compressed.
 */

const INSTALLER_VERSION = '@VERSION@';

/*@LINUX_PACKAGE@*/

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

/** Makes the Linux package from the programs installed just now. False if this was packed without them. */
function writeLinuxPackage(string $target): bool
{
    foreach (LINUX_PACKAGE_FILES as $path) {
        if (!is_file("$target/$path")) {
            return false;
        }
    }
    $full = "$target/" . LINUX_PACKAGE;
    $new = "$full.new";
    $output = @gzopen($new, 'wb9');
    $written = (bool) $output;
    foreach ($output ? LINUX_PACKAGE_FILES : [] as $name => $path) {
        $size = (int) filesize("$target/$path");
        $written = $written && gzwrite($output, tarHeader($name, $size, time()))
            && stream_copy_to_stream(fopen("$target/$path", 'rb'), $output) === $size && gzwrite($output, tarGap($size)) !== false;
    }
    if (!$written || !gzwrite($output, str_repeat("\0", 1024)) || !gzclose($output) || !@chmod($new, 0644) || !@rename($new, $full)) {
        $reason = error_get_last()['message'] ?? 'unknown error';
        @unlink($new);
        throw new InstallError("Can't write $full: $reason");
    }

    return true;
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
    $made = writeLinuxPackage($target) ? 1 : 0;

    $config = "$target/config.php";
    $kept = is_file($config);
    if (!$kept) {
        $list = implode(', ', array_map(fn(string $host) => var_export($host, true), $hosts));
        if (@file_put_contents($config, "<?php\n// The host names the Commander is reached by.\nconst ALLOWED_HOSTS = [$list];\n\n"
            . "// Without this the files of the server can only be read, and no commands run. Remove the // only if the web server asks for a password here.\n// const FULL_ACCESS = true;\n") === false) {
            throw new InstallError("Can't write $config");
        }
    }

    return [count($header['files']) + $made, $kept];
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
            . "  htpasswd -cB /etc/httpd/commander.htpasswd <user>\n\n"
            . "Until config.php says FULL_ACCESS it only reads. commander.php, the single file, has its own password and does everything.\n";
    } catch (InstallError $error) {
        fwrite(STDERR, $error->getMessage() . "\n");
        exit(1);
    }
    exit(0);
}

// It doesn't install from a browser: PHP can't tell for sure whether the web server has asked for a password.
http_response_code(403);
header('Content-Type: text/plain; charset=utf-8');
echo "Run this installer from the command line, and delete it from here:\n  php ", basename(__FILE__), " <target folder> <host name>\n"
    . "Without a command line use commander.php, the single-file version: it has its own login.\n";
__halt_compiler();