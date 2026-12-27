<?php
declare(strict_types=1);

/*
 * Tömörített fájlok mappaként. Ha egy kérés útvonala egy tömörített fájl belsejébe vezet ("/a/b.zip/c.txt"),
 * a kérést a segédprogram végzi el itt a szerveren: helper/server-linux-…, egy kérésre indul, és ugyanazt a
 * nyelvet beszéli, mint az api.php. Más futtatható program nem kell hozzá. Ugyanez a program keres az archívumokban,
 * gyűjti össze az almappák fájljait, keresi az azonos fájlokat, és veti össze a mappákat.
 */

/** Amelyik nevű fájlba be lehet lépni; ugyanez a lista van a js/paths.js-ben és a segédprogramban. */
const ARCHIVE_NAME = '/\.(zip|jar|war|apk|xpi|epub|cbz|docx|xlsx|pptx|odt|ods|odp|7z|cb7|rar|cbr|iso|tar|tgz|tbz2?|txz|tzst|gz|bz2|xz|zst)$/i';

/** Egy archívum belsejébe vezet-e az útvonal; folder: a tartalmáról van szó, tehát maga a fájl is. */
function insideArchive(string $path, bool $folder = false): bool
{
    static $known = [];
    $parts = explode('/', trim($path, '/'));
    $count = count($parts) - ($folder ? 0 : 1);
    $prefix = '';
    for ($i = 0; $i < $count; $i++) {
        $prefix .= "/$parts[$i]";
        // Ami még nincs meg, abból új archívum lesz.
        if (preg_match(ARCHIVE_NAME, $parts[$i]) && ($known[$prefix] ??= is_file($prefix) || !file_exists($prefix))) {
            return true;
        }
    }

    return false;
}

/**
 * Ha a kérés archívumot érint, a segédprogramnak szóló paraméterek, különben null.
 * @return array<string, string>|null
 */
function archiveRequest(string $action): ?array
{
    $path = param('path');
    $parameters = array_filter($_POST + $_GET, is_string(...));
    $touched = match ($action) {
        'list', 'info', 'attributes' => insideArchive($path, true),
        'findfiles' => insideArchive($path, true) || preg_match('/"(archives|bulk)":true/', param('options')),
        'read', 'find', 'image', 'media', 'load', 'save', 'stat', 'download', 'mkdirs', 'remove' => insideArchive($path),
        'bulk', 'pack', 'unstage', 'duplicates', 'tree', 'digests', 'text' => true,
        default => false,
    };
    if ($action === 'mkdir') {
        $parameters['name'] = absolutePath(param('name'), $path);
        $touched = insideArchive($parameters['name']);
    } elseif ($action === 'scan') {
        $target = param('target');
        if ($target !== '') {
            $folder = str_ends_with($target, '/');
            $parameters['target'] = absolutePath($target, $path) . ($folder ? '/' : '');
            $touched = insideArchive($parameters['target'], $folder);
        }
        $touched = $touched || insideArchive($path, true);
    } elseif (in_array($action, ['copy', 'move', 'delete'], true)) {
        foreach (listParam() as $item) {
            if (insideArchive((string) ($item['from'] ?? '')) || insideArchive((string) ($item['to'] ?? ''))) {
                $touched = true;
                break;
            }
        }
    } elseif ($action === 'sizes') {
        foreach (listParam() as $item) {
            $touched = $touched || (is_string($item) && insideArchive($item, true));
        }
    } elseif ($action === 'checksums') {
        $touched = insideArchive($path, true);
        foreach ($touched ? [] : listParam() as $name) {
            $touched = $touched || (is_string($name) && insideArchive(rtrim($path, '/') . "/$name"));
        }
    }

    return $touched ? $parameters : null;
}

/** A géphez való segédprogram. */
function archiveProgram(): string
{
    $machine = ['x86_64' => 'amd64', 'amd64' => 'amd64', 'aarch64' => 'arm64', 'arm64' => 'arm64'][function_exists('php_uname') ? php_uname('m') : 'x86_64'] ?? '';
    needPrograms();
    if (defined('SINGLE_FILE') && PHP_OS_FAMILY === 'Linux' && $machine !== '') {
        return singleProgram("helper/server-linux-$machine");
    }
    $program = __DIR__ . "/helper/server-linux-$machine";
    if (PHP_OS_FAMILY !== 'Linux' || $machine === '' || !is_file($program)) {
        throw new ApiError('This needs the program helper/server-linux-' . ($machine ?: '…') . ' on the server');
    }
    if (!is_executable($program)) {
        throw new ApiError("This needs an executable $program (chmod 755)");
    }

    return $program;
}

/** Egy dokumentum szövege a kereséshez; null, ha nem olvasható, vagy nincs meg a program. */
function documentText(string $path): ?string
{
    try {
        $process = proc_open([archiveProgram(), '-api'], [['pipe', 'r'], ['pipe', 'w'], ['file', '/dev/null', 'w']], $pipes, '/');
    } catch (ApiError) {
        return null;
    }
    if (!$process) {
        return null;
    }
    @fwrite($pipes[0], json_encode(['params' => ['action' => 'text', 'path' => $path], 'passwords' => ''], JSON_INVALID_UTF8_SUBSTITUTE) . "\n");
    fclose($pipes[0]);
    $start = json_decode((string) fgets($pipes[1]), true);
    $text = (string) stream_get_contents($pipes[1]);
    fclose($pipes[1]);
    proc_close($process);

    return ($start['status'] ?? 0) === 200 ? $text : null;
}

/** A kérés a segédprogramnak, a válasza a böngészőnek. @param array<string, string> $parameters */
function runArchiveRequest(array $parameters): void
{
    $body = str_starts_with($_SERVER['CONTENT_TYPE'] ?? '', 'application/octet-stream') ? requestBody() : '';
    noTimeLimit();
    ignore_user_abort(true);
    $null = ['file', '/dev/null', 'w'];
    $process = proc_open([archiveProgram(), '-api'], [['pipe', 'r'], ['pipe', 'w'], $null], $pipes, '/');
    if (!$process) {
        throw new ApiError("Can't start the archive program");
    }
    [$input, $output] = $pipes;
    try {
        @fwrite($input, json_encode([
            'params' => (object) $parameters,
            'passwords' => $_SERVER['HTTP_X_COMMANDER_PASSWORDS'] ?? '', // nem az URL-ben: az a naplóba kerülne
        ], JSON_THROW_ON_ERROR | JSON_INVALID_UTF8_SUBSTITUTE) . "\n");
        @fwrite($input, $body);
        fclose($input);

        $start = json_decode((string) fgets($output), true);
        if (!is_array($start)) {
            throw new ApiError('The archive program stopped unexpectedly');
        }
        http_response_code((int) $start['status']);
        foreach ($start['headers'] as $name => $value) {
            header("$name: $value");
        }
        $stream = str_contains($start['headers']['Content-Type'] ?? '', 'ndjson');
        while (($data = fread($output, 1 << 20)) !== false && ($data !== '' || !feof($output))) {
            echo $data;
            if ($stream && str_ends_with($data, "\n")) {
                echo str_repeat(' ', 4096); // lásd: send()
            }
            flush();
            if (connection_aborted()) {
                proc_terminate($process); // az átmeneti fájljait még letörli
                break;
            }
        }
    } finally {
        fclose($output);
        proc_close($process);
    }
}
