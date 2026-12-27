<?php
declare(strict_types=1);

/*
 * Fájlműveletek: felmérés, másolás, áthelyezés, törlés, mappakészítés, olvasás és keresés.
 * A hosszú műveletek tételenként haladnak, és az első kérdéses tételnél megállnak: a folytatásról a kliens dönt.
 */

const COPY_CHUNK = 8 << 20;
const READ_LIMIT = 1 << 20;
const REPORT_SECONDS = 0.05;

final class FileExists extends RuntimeException {}
final class Aborted extends RuntimeException {}

/** Az utolsó PHP-figyelmeztetés lényege, pl. "Permission denied". */
function lastError(): string
{
    $message = error_get_last()['message'] ?? 'Unknown error';

    return substr($message, (int) strrpos($message, ': ') + (str_contains($message, ': ') ? 2 : 0));
}

/** A PHP-t futtató felhasználó. @return array{name: string, dir: string} */
function currentUser(): array
{
    $id = (string) (function_exists('posix_geteuid') ? posix_geteuid() : @fileowner('/proc/self'));
    foreach (@file('/etc/passwd', FILE_IGNORE_NEW_LINES) ?: [] as $line) {
        $fields = explode(':', $line);
        if (($fields[2] ?? '') === $id) {
            return ['name' => $fields[0], 'dir' => $fields[5]];
        }
    }

    return ['name' => $id, 'dir' => @is_readable('/') ? '/' : __DIR__];
}

/** Teljes útvonal a . és .. feloldásával; a ~ a saját mappa. */
function absolutePath(string $path, string $base): string
{
    if ($path === '~' || str_starts_with($path, '~/')) {
        $path = currentUser()['dir'] . substr($path, 1);
    } elseif (!str_starts_with($path, '/')) {
        $path = "$base/$path";
    }
    $parts = [];
    foreach (explode('/', $path) as $part) {
        if ($part === '..') {
            array_pop($parts);
        } elseif ($part !== '' && $part !== '.') {
            $parts[] = $part;
        }
    }

    return '/' . implode('/', $parts);
}

/** A valódi hely: a létező szülőmappa linkjeit feloldja, a maradékot változatlanul hozzáteszi. */
function canonicalPath(string $path): string
{
    $rest = '/' . basename($path);
    $parent = dirname($path);
    while (($real = realpath($parent)) === false) {
        $rest = '/' . basename($parent) . $rest;
        $parent = dirname($parent);
    }

    return rtrim($real, '/') . $rest;
}

/** Egyetlen átnevezéssel odavihető-e. (Ugyanaz a lemez két helyre csatolva sem az.) */
function sameFilesystem(string $from, string $to): bool
{
    $from = canonicalPath($from);
    $parent = dirname(canonicalPath($to));
    while (!is_dir($parent)) {
        $parent = dirname($parent);
    }

    return lstat($from)['dev'] === stat($parent)['dev'] && mountOf($from)['path'] === mountOf($parent)['path'];
}

/**
 * Egy fájl vagy egy mappa a teljes tartalmával, a mappák elöl. A linkekbe nem lép be. Ha van cél, azt is megadja.
 * Áthelyezésnél, ami egyben átnevezhető, az egyetlen tétel; a többi mappa a tartalma után még egyszer jön,
 * hogy kiürülve törölhető legyen. Az unread: nem olvasható mappa, a tartalma kimaradt.
 */
function walk(string $path, string $to = '', bool $move = false): Generator
{
    $stat = @lstat($path);
    if (!$stat) {
        throw new ApiError("File not found: $path");
    }
    $link = is_link($path);
    $dir = !$link && is_dir($path);
    $whole = $move && !is_dir($to) && sameFilesystem($path, $to);
    $item = ['from' => $path, 'dir' => $dir, 'size' => $dir || $link || $whole ? 0 : $stat['size']];
    $names = $dir && !$whole ? @scandir($path) : [];
    yield $item + ($to === '' ? [] : ['to' => $to]) + ($names === false ? ['unread' => true] : []);
    if (!$dir || $whole) {
        return;
    }
    foreach ($names ?: [] as $name) {
        if ($name !== '.' && $name !== '..') {
            yield from walk("$path/$name", $to === '' ? '' : "$to/$name", $move);
        }
    }
    if ($move) {
        yield $item + ['remove' => true];
    }
}

/**
 * A művelet összes tétele. Ha van cél, mindegyikhez megadja, hová kerül.
 * @param list<string> $names @return list<array{from: string, dir: bool, size: int, to?: string, unread?: true, remove?: true}>
 */
function scanItems(string $base, array $names, string $target, bool $move): array
{
    noTimeLimit();
    setting('memory_limit', '1G');
    $items = [];
    $destination = absolutePath($target, $base);
    $verb = $move ? 'move' : 'copy';
    $into = count($names) > 1 || str_ends_with($target, '/') || is_dir($destination);

    foreach ($names as $name) {
        if (!is_string($name) || in_array($name, ['', '.', '..'], true) || str_contains($name, '/') || str_contains($name, "\0")) {
            throw new ApiError('Invalid file name');
        }
        $root = rtrim($base, '/') . "/$name";
        $to = $into ? rtrim($destination, '/') . "/$name" : $destination;
        if ($target !== '') {
            $source = canonicalPath($root);
            $result = canonicalPath($to);
            if ($source === $result) {
                throw new ApiError("You can't $verb a file to itself");
            }
            if (is_dir($root) && !is_link($root) && str_starts_with($result, "$source/")) {
                throw new ApiError("You can't $verb a directory into itself");
            }
        }
        foreach (walk($root, $target === '' ? '' : $to, $move) as $item) {
            $items[] = $item;
        }
    }

    return $items;
}

/**
 * Sorban elvégzi a munkát, és közben jelenti, hol tart: {"at":3,"bytes":1024}. Vége: {"done":true}, vagy
 * {"stop":3,"exists":true} illetve {"stop":3,"error":"…"}, ha a 3-as tételről dönteni kell; {"stop":3,"notrash":true,"error":"…"}: nem mehet a lomtárba.
 * @param list<array<string, string>> $items @param Closure(array<string, string>, int, Closure(int): void): void $work
 */
function processItems(array $items, Closure $work): void
{
    startStream();
    $last = 0.0;
    try {
        foreach ($items as $index => $item) {
            $report = function (int $bytes) use ($index, &$last): void {
                if (microtime(true) - $last < REPORT_SECONDS) {
                    return;
                }
                send(['at' => $index, 'bytes' => $bytes]);
                $last = microtime(true);
                if (connection_aborted()) {
                    throw new Aborted();
                }
            };
            $report(0);
            try {
                $work($item, $index, $report);
            } catch (FileExists) {
                send(['stop' => $index, 'exists' => true]);
                return;
            } catch (NoTrash $e) {
                send(['stop' => $index, 'notrash' => true, 'error' => $e->getMessage()]);
                return;
            } catch (ApiError $e) {
                send(['stop' => $index, 'error' => $e->getMessage()]);
                return;
            }
        }
        send(['done' => true]);
    } catch (Aborted) {
        // A felhasználó megszakította; a félkész fájlt a másolás már eltakarította.
    }
}

/** @param 'ask'|'overwrite'|'append' $mode @param Closure(int): void $report */
function copyItem(string $from, string $to, string $mode, Closure $report): void
{
    clearstatcache();
    $isDir = is_dir($from) && !is_link($from);
    if (!is_dir(dirname($to)) && !@mkdir(dirname($to), recursive: true)) {
        throw new ApiError("Can't create the directory: " . lastError());
    }
    if ($isDir) {
        if (!is_readable($from)) {
            throw new ApiError('Access denied');
        }
        if (is_dir($to)) {
            return;
        }
        if (is_link($to) || file_exists($to)) {
            throw new ApiError('A file with this name already exists');
        }
        if (!@mkdir($to)) {
            throw new ApiError(lastError());
        }
        @chmod($to, fileperms($from) & 0777 | 0700);
        return;
    }

    if (is_dir($to) && !is_link($to)) {
        throw new ApiError('A directory with this name already exists');
    }
    if ($mode === 'ask' && (is_link($to) || file_exists($to))) {
        throw new FileExists();
    }
    if ($mode === 'append') {
        appendFile($from, $to, $report);
        return;
    }

    if (!is_link($from) && !is_link($to) && is_file($to) && onlyInPlace($to)) {
        if (sameFile($from, $to)) {
            throw new ApiError("You can't copy a file to itself");
        }
        copyContents($from, $to, 'r+', $report);
        @touch($to, (int) filemtime($from));
        return;
    }

    // Átmeneti néven készül, így megszakadáskor a régi fájl ép marad, és félkész sem keletkezik.
    $temporary = dirname($to) . '/.commander-' . bin2hex(random_bytes(6));
    try {
        if (is_link($from)) {
            if (!@symlink((string) readlink($from), $temporary)) {
                throw new ApiError(lastError());
            }
        } else {
            copyContents($from, $temporary, 'x', $report);
            @chmod($temporary, fileperms($from) & 0777);
            @touch($temporary, (int) filemtime($from));
        }
        if (!@rename($temporary, $to)) {
            throw new ApiError(lastError());
        }
    } finally {
        if (is_link($temporary) || file_exists($temporary)) {
            @unlink($temporary);
        }
    }
}

/** @param Closure(int): void $report */
function appendFile(string $from, string $to, Closure $report): void
{
    $size = (int) filesize($to);
    try {
        copyContents($from, $to, 'c', $report);
    } catch (RuntimeException $e) {
        $file = @fopen($to, 'r+');
        if ($file) {
            ftruncate($file, $size);
        }
        throw $e;
    }
}

/** A mappába nem lehet új (átmeneti) fájlt tenni, de a meglévő fájl írható: csak helyben írható felül. */
function onlyInPlace(string $path): bool
{
    clearstatcache();

    return is_file($path) && is_writable($path) && !is_writable(dirname($path));
}

/** A két név ugyanaz a fájl-e. */
function sameFile(string $a, string $b): bool
{
    [$first, $second] = [@stat($a), @stat($b)];

    return $first && $second && $first['dev'] === $second['dev'] && $first['ino'] === $second['ino'];
}

/** @param 'x'|'c'|'r+' $mode új fájl, a meglévő folytatása, vagy a felülírása @param Closure(int): void $report */
function copyContents(string $from, string $to, string $mode, Closure $report): void
{
    if (!is_file($from)) {
        throw new ApiError('Not a regular file'); // pl. csővezeték, ami olvasáskor örökre várna
    }
    $in = @fopen($from, 'r');
    if (!$in) {
        throw new ApiError(lastError());
    }
    $mask = umask(0077); // amíg nem kapja meg a végleges jogait, más ne olvashassa
    $out = @fopen($to, $mode);
    umask($mask);
    if (!$out) {
        throw new ApiError(lastError());
    }
    if ($mode === 'r+') {
        ftruncate($out, 0);
    }
    fseek($out, 0, SEEK_END);
    $start = (int) ftell($out);
    $copied = 0;
    do {
        $count = @stream_copy_to_stream($in, $out, COPY_CHUNK);
        if ($count === false) {
            throw new ApiError(lastError());
        }
        $copied += $count;
        $report($copied);
    } while ($count > 0);

    if (!fflush($out) || fstat($out)['size'] !== $start + $copied || $copied < fstat($in)['size']) {
        throw new ApiError("The file couldn't be written completely");
    }
}

/**
 * Átnevezés, vagy másik fájlrendszerre másolás és törlés. A mappákból ide az kerül, ami egyben átnevezhető,
 * a többi tételenként: előbb a mappa létrehozása, aztán a tartalma, végül removeEmptied().
 * @param 'ask'|'overwrite'|'append' $mode @param Closure(int): void $report
 */
function moveItem(string $from, string $to, string $mode, Closure $report): void
{
    clearstatcache();
    if (!is_writable(dirname($from))) { // ne utólag, a másolat elkészülte után derüljön ki
        throw new ApiError('Permission denied');
    }
    $isDir = is_dir($from) && !is_link($from);
    $exists = is_link($to) || file_exists($to);
    if (($isDir && $exists) || $mode === 'append' || !sameFilesystem($from, $to) || ($exists && $mode === 'overwrite' && onlyInPlace($to))) {
        copyItem($from, $to, $mode, $report);
        if (!$isDir) {
            deleteItem($from);
        }
        return;
    }

    if (is_dir($to) && !is_link($to)) {
        throw new ApiError('A directory with this name already exists');
    }
    if ($exists && $mode === 'ask') {
        throw new FileExists();
    }
    if (!is_dir(dirname($to)) && !@mkdir(dirname($to), recursive: true)) {
        throw new ApiError("Can't create the directory: " . lastError());
    }
    if (!@rename($from, $to)) {
        throw new ApiError(lastError());
    }
    clearstatcache();
    if (!$isDir && (is_link($from) || file_exists($from))) {
        deleteItem($from); // ugyanannak a fájlnak a két neve között a rename nem csinál semmit
    }
}

/** Az áthelyezés végén a mappa, ha kiürült; ha kihagytak belőle valamit, marad. */
function removeEmptied(string $path): void
{
    if (count(@scandir($path) ?: []) === 2) {
        deleteItem($path);
    }
}

/** Egyetlen fájlt, linket vagy üres mappát töröl, véglegesen. */
function deleteItem(string $path): void
{
    clearstatcache();
    $isDir = is_dir($path) && !is_link($path);
    if (!($isDir ? @rmdir($path) : @unlink($path))) {
        throw new ApiError(lastError());
    }
}

/** @return array{path: string} */
function makeDirectory(string $base, string $name): array
{
    $path = absolutePath($name, $base);
    if (file_exists($path) || is_link($path)) {
        throw new ApiError('A file or directory with this name already exists');
    }
    if (!@mkdir($path, recursive: true)) {
        throw new ApiError(lastError());
    }

    return ['path' => $path];
}

/** @return resource */
function openFile(string $path)
{
    if (!is_file($path)) {
        throw new ApiError(file_exists($path) ? 'Not a regular file' : 'File not found');
    }
    $file = @fopen($path, 'r');
    if (!$file) {
        throw new ApiError(lastError());
    }

    return $file;
}

/** A fájl egy darabja nyersen; a teljes méret az X-File-Size fejlécben. */
function readPart(string $path, int $offset, int $length): void
{
    $file = openFile($path);
    $size = fstat($file)['size'];
    if ($size === 0) { // a /proc fájljai nulla méretűnek látszanak
        $data = (string) stream_get_contents($file, READ_LIMIT);
        $size = strlen($data);
        $data = substr($data, $offset, $length);
    } else {
        $data = (string) stream_get_contents($file, min($length, READ_LIMIT), $offset);
    }
    header('Content-Type: application/octet-stream');
    header("X-File-Size: $size");
    echo $data;
}

/** @return array{offset: int} a találat helye, vagy -1 */
function findInFile(string $path, int $offset, string $needle): array
{
    noTimeLimit();
    $file = openFile($path);
    fseek($file, $offset);
    $overlap = strlen($needle) - 1;
    $tail = '';
    while ($overlap >= 0 && ($data = (string) fread($file, READ_LIMIT)) !== '') {
        $data = $tail . $data;
        $found = stripos($data, $needle);
        if ($found !== false) {
            return ['offset' => $offset + $found];
        }
        $tail = $overlap ? substr($data, -$overlap) : '';
        $offset += strlen($data) - strlen($tail);
    }

    return ['offset' => -1];
}
