<?php
declare(strict_types=1);

/*
 * A panelek mögötti szolgáltatások: mappaméretek, fájlkeresés, képek, a szerkesztő betöltése és mentése,
 * jogosultságok, memóriaadatok, a saját beállítófájlok helye.
 */

const EDIT_LIMIT = 10 << 20;
const IMAGE_LIMIT = 64 << 20;
const FOUND_LIMIT = 5000;
const CONFIG_DIR = '/var/lib/commander';
/** Ezekbe a fájlrendszerekbe a keresés nem megy bele: nem valódi fájlok, és némelyik olvasása örökre várna. */
const PSEUDO_FILESYSTEMS = ['proc', 'sysfs', 'devtmpfs', 'devpts', 'cgroup', 'cgroup2', 'securityfs', 'debugfs',
    'tracefs', 'pstore', 'bpf', 'mqueue', 'hugetlbfs', 'configfs', 'fusectl', 'autofs', 'binfmt_misc', 'efivarfs'];

/** Az időnként küldött életjel; közben azt is észreveszi, ha a felhasználó megszakította. */
function heartbeat(array $message, float &$last): void
{
    if (microtime(true) - $last < 0.15) {
        return;
    }
    $last = microtime(true);
    send($message);
    if (connection_aborted()) {
        throw new Aborted();
    }
}

/**
 * Mappák teljes mérete: {"at":0,"files":…,"dirs":…,"bytes":…} menet közben, a végén {"sizes":[…]}.
 * A linkeket nem követi, és a többször belinkelt fájlt egyszer számolja.
 * @param list<string> $paths
 */
function directorySizes(array $paths): void
{
    startStream();
    $last = 0.0;
    $results = [];
    try {
        foreach ($paths as $index => $path) {
            $total = ['files' => 0, 'dirs' => 0, 'bytes' => 0, 'denied' => 0];
            $seen = [];
            $stack = [$path];
            while ($stack) {
                $dir = array_pop($stack);
                $names = @scandir($dir, SCANDIR_SORT_NONE);
                if ($names === false) {
                    $total['denied']++;
                    continue;
                }
                foreach ($names as $name) {
                    if ($name === '.' || $name === '..') {
                        continue;
                    }
                    $full = "$dir/$name";
                    $stat = @lstat($full);
                    if (!$stat) {
                        continue;
                    }
                    if (($stat['mode'] & 0170000) === 0040000) {
                        $total['dirs']++;
                        $stack[] = $full;
                    } else {
                        $total['files']++;
                        $key = $stat['dev'] . ':' . $stat['ino'];
                        if ($stat['nlink'] < 2 || !isset($seen[$key])) {
                            $total['bytes'] += $stat['size'];
                            $seen[$key] = true;
                        }
                    }
                }
                heartbeat(['at' => $index] + $total, $last);
            }
            $results[] = $total;
        }
        send(['sizes' => $results, 'done' => true]);
    } catch (Aborted) {
    }
}

/**
 * Alt+F7: fájlok keresése név és tartalom szerint. Menet közben {"scan":"/mappa"}, találatonként
 * {"found":"/út","dir":false}, a végén {"done":true}.
 */
function findFiles(string $path, string $mask, string $text): void
{
    if (!is_dir($path)) {
        throw new ApiError('Directory not found');
    }
    $pattern = maskPattern($mask);
    startStream();
    $last = 0.0;
    $found = 0;
    $stack = [rtrim($path, '/') ?: '/'];
    try {
        while ($stack) {
            $dir = array_pop($stack);
            heartbeat(['scan' => $dir], $last);
            $names = @scandir($dir);
            if ($names === false) {
                continue;
            }
            $subdirs = [];
            foreach ($names as $name) {
                if ($name === '.' || $name === '..') {
                    continue;
                }
                $full = ($dir === '/' ? '' : $dir) . "/$name";
                $isDir = is_dir($full) && !is_link($full);
                if ($isDir && !in_array(mountOf($full)['type'], PSEUDO_FILESYSTEMS, true)) {
                    $subdirs[] = $full;
                }
                if (!preg_match($pattern, $name) || ($text !== '' && ($isDir || !fileContains($full, $text, $last)))) {
                    continue;
                }
                send(['found' => $full, 'dir' => $isDir]);
                if (++$found >= FOUND_LIMIT) {
                    send(['done' => true, 'limit' => true]);
                    return;
                }
            }
            // A veremből visszafelé jönnek ki: így ábécérendben járja be őket.
            foreach (array_reverse($subdirs) as $subdir) {
                $stack[] = $subdir;
            }
        }
        send(['done' => true]);
    } catch (Aborted) {
    }
}

/** A DOS-os maszk (* és ?, a *.* mindenre illik) reguláris kifejezésként; több maszk szóközzel vagy vesszővel. */
function maskPattern(string $mask): string
{
    $parts = [];
    foreach (preg_split('/[\s,;]+/', trim($mask) ?: '*') ?: ['*'] as $part) {
        if ($part === '*.*' || $part === '*') {
            return '/^/';
        }
        $parts[] = str_replace(['\*', '\?'], ['.*', '.'], preg_quote($part, '/'));
    }

    return '/^(?:' . implode('|', $parts) . ')$/iu';
}

/** Kis- és nagybetűtől függetlenül, darabokban olvasva, hogy a nagy fájl se töltse meg a memóriát. */
function fileContains(string $path, string $needle, float &$last): bool
{
    if (!is_file($path) || !is_readable($path)) {
        return false;
    }
    $file = @fopen($path, 'r');
    if (!$file) {
        return false;
    }
    $overlap = strlen($needle) - 1;
    $tail = '';
    while (!feof($file)) {
        $chunk = (string) fread($file, 1 << 20);
        if (stripos($tail . $chunk, $needle) !== false) {
            return true;
        }
        $tail = $overlap > 0 ? substr($tail . $chunk, -$overlap) : '';
        heartbeat([], $last);
    }

    return false;
}

/** Ctrl+Q egy képen: a kép maga, a valódi típusával. */
function sendImage(string $path): void
{
    $file = openFile($path);
    $size = fstat($file)['size'];
    if ($size > IMAGE_LIMIT) {
        throw new ApiError('The image is too large');
    }
    $type = (string) (new finfo(FILEINFO_MIME_TYPE))->file($path);
    if (!str_starts_with($type, 'image/')) {
        throw new ApiError('Not an image');
    }
    header("Content-Type: $type");
    header("Content-Length: $size");
    fpassthru($file);
}

/** A szerkesztőnek: az egész fájl, a méretével, idejével és azzal, hogy írható-e. */
function loadFile(string $path): void
{
    $file = openFile($path);
    $stat = fstat($file);
    if ($stat['size'] > EDIT_LIMIT) {
        throw new ApiError('The file is too large');
    }
    header('Content-Type: application/octet-stream');
    header("X-File-Time: {$stat['mtime']}");
    header("X-File-Size: {$stat['size']}");
    header('X-File-Writable: ' . (is_writable($path) ? '1' : '0'));
    echo stream_get_contents($file);
}

/**
 * Mentés átmeneti fájlba, aztán átnevezéssel: így sosem marad félig írt fájl. A jogok megmaradnak.
 * Ha azóta más is módosította (time/size eltér), csak force-ra írja felül.
 * @return array{time: int, size: int}
 */
function saveFile(string $path, string $data, string $time, string $size, bool $force): array
{
    clearstatcache();
    $exists = file_exists($path);
    if ($exists && !is_file($path)) {
        throw new ApiError('Not a regular file');
    }
    if ($exists && !$force && $time !== '' && ((string) filemtime($path) !== $time || (string) filesize($path) !== $size)) {
        return ['changed' => true] + ['time' => 0, 'size' => 0];
    }
    if (!$exists && !$force && $time !== '') {
        throw new ApiError('The file has been deleted');
    }
    $dir = dirname($path);
    if (!is_dir($dir)) {
        throw new ApiError('Directory not found');
    }
    // A link célját írjuk, a linket magát nem cseréljük le.
    $target = is_link($path) ? (realpath($path) ?: $path) : $path;
    $temporary = dirname($target) . '/.commander-' . bin2hex(random_bytes(6));
    $mask = umask(0077);
    $written = @file_put_contents($temporary, $data, LOCK_EX);
    umask($mask);
    try {
        if ($written !== strlen($data)) {
            throw new ApiError(is_writable(dirname($target)) ? lastError() : 'Permission denied');
        }
        if ($exists) {
            $stat = stat($target);
            @chmod($temporary, $stat['mode'] & 07777);
            @chown($temporary, $stat['uid']);
            @chgrp($temporary, $stat['gid']);
        } else {
            @chmod($temporary, 0666 & ~umask());
        }
        if (!@rename($temporary, $target)) {
            throw new ApiError(lastError());
        }
    } finally {
        if (file_exists($temporary)) {
            @unlink($temporary);
        }
    }
    clearstatcache();

    return ['time' => (int) filemtime($target), 'size' => (int) filesize($target)];
}

/**
 * Ctrl+A: jogok és módosítási idő. A set és a clear bitmaszkok, a time üres, ha marad.
 * @param list<string> $names
 */
function setAttributes(string $base, array $names, int $set, int $clear, string $time): array
{
    $errors = [];
    foreach ($names as $name) {
        if (!is_string($name) || $name === '' || str_contains($name, '/')) {
            throw new ApiError('Invalid file name');
        }
        $path = rtrim($base, '/') . "/$name";
        clearstatcache();
        $stat = @lstat($path);
        if (!$stat) {
            $errors[] = "$name: File not found";
            continue;
        }
        if (!is_link($path) && ($set || $clear) && !@chmod($path, ($stat['mode'] & 07777 | $set) & ~$clear)) {
            $errors[] = "$name: " . lastError();
            continue;
        }
        if ($time !== '' && !@touch($path, (int) $time)) {
            $errors[] = "$name: " . lastError();
        }
    }

    return ['errors' => $errors];
}

/** Alt+F5: a gép memóriája és terhelése. @return array<string, mixed> */
function memoryInfo(): array
{
    preg_match_all('/^(\w+):\s+(\d+)/m', (string) @file_get_contents('/proc/meminfo'), $m);
    $memory = array_map(fn($kb) => 1024 * (int) $kb, array_combine($m[1], $m[2]));
    $load = explode(' ', (string) @file_get_contents('/proc/loadavg'));
    $processes = count(glob('/proc/[0-9]*', GLOB_ONLYDIR) ?: []);

    return [
        'memory' => array_intersect_key($memory, array_flip(['MemTotal', 'MemFree', 'MemAvailable', 'Buffers', 'Cached', 'SwapTotal', 'SwapFree'])),
        'load' => array_slice($load, 0, 3),
        'uptime' => (int) (float) @file_get_contents('/proc/uptime'),
        'processes' => $processes,
        'cpus' => preg_match_all('/^processor/m', (string) @file_get_contents('/proc/cpuinfo')),
        'host' => gethostname(),
        'user' => currentUser()['name'],
    ];
}

/** A Commander saját fájljainak helye (felhasználói menü, kiterjesztések, beállítások). @return array<string, string> */
function setup(): array
{
    if (!is_dir(CONFIG_DIR)) {
        @mkdir(CONFIG_DIR, 0700, true);
    }
    $user = currentUser();

    return ['config' => CONFIG_DIR, 'home' => $user['dir'], 'user' => $user['name'], 'host' => (string) gethostname()];
}
