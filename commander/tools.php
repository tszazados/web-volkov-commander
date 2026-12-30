<?php
declare(strict_types=1);

/*
 * A panelek mögötti szolgáltatások: mappaméretek, fájlkeresés, képek, a szerkesztő betöltése és mentése,
 * jogosultságok, memóriaadatok, a saját beállítófájlok helye.
 */

const EDIT_LIMIT = 30 << 20;
const IMAGE_LIMIT = 64 << 20;
const FOUND_LIMIT = 5000;
/** Amelyik fájloknak a szövegét a helper/ programja kiolvassa (document.go). */
const TEXT_DOCUMENT = '/\.(docx|docm|dotx|xlsx|xlsm|xltx|pptx|pptm|ppsx|odt|ott|ods|odp)$/i';
/** Amit a böngésző lejátszójának adunk; a típus a névből jön, hogy a fájl ne lehessen például weboldal. */
const MEDIA_TYPES = [
    'mp4' => 'video/mp4', 'm4v' => 'video/mp4', 'mov' => 'video/mp4', 'webm' => 'video/webm', 'mkv' => 'video/webm', 'ogv' => 'video/ogg', '3gp' => 'video/3gpp',
    'mp3' => 'audio/mpeg', 'm4a' => 'audio/mp4', 'aac' => 'audio/aac', 'ogg' => 'audio/ogg', 'oga' => 'audio/ogg', 'opus' => 'audio/ogg', 'flac' => 'audio/flac', 'wav' => 'audio/wav',
];
const MEDIA_PIECE = 4 << 20;
/** A Commander saját fájljai a configDir() mappában; ezek ilyenkor is menthetők. */
const OWN_FILES = ['setup.json', 'vc.mnu', 'vc.ext'];
/** Amelyik kérés a szerveren bármit megváltoztathat. A saját jelszó nélküli változatban a telefonok sem változhatnak. */
const CHANGING_ACTIONS = ['run', 'copy', 'move', 'delete', 'mkdir', 'save', 'attributes', 'upload', 'mkdirs', 'remove', 'pack', 'trash', 'trashrestore', 'trashpurge', 'shareupload'];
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
 * Fájlok SHA-256 összege: {"at": sorszám, "sum": …} vagy {"at", "error"}, közben {"scan", "bytes"}.
 * @param list<mixed> $names a mappához mért nevek
 */
function checksums(string $path, array $names): void
{
    startStream();
    $last = 0.0;
    $read = 0;
    $results = ''; // sok apró fájlnál ne menjen mindegyik után kitöltés is (send)
    try {
        foreach ($names as $at => $name) {
            $full = rtrim($path, '/') . '/' . (is_string($name) ? $name : '');
            try {
                $file = openFile($full);
                $hash = hash_init('sha256');
                while (!feof($file)) {
                    $data = @fread($file, 1 << 20);
                    if ($data === false) {
                        throw new ApiError(lastError());
                    }
                    hash_update($hash, $data);
                    $read += strlen($data);
                    if (microtime(true) - $last >= 0.15) {
                        echo $results;
                        $results = '';
                    }
                    heartbeat(['scan' => $full, 'bytes' => $read], $last);
                }
                fclose($file);
                $result = ['sum' => hash_final($hash)];
            } catch (ApiError $e) {
                $result = ['error' => $e->getMessage()];
            }
            $results .= json_encode(['at' => $at] + $result, JSON_THROW_ON_ERROR | JSON_INVALID_UTF8_SUBSTITUTE) . "\n";
        }
    } catch (Aborted) {
        return;
    }
    echo $results;
    send(['done' => true]);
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

/** A keresés feltételei a néven és a szövegen túl; ami hiányzik, az nem szűr. */
final class FindOptions
{
    public string $pattern;
    public ?string $exclude;
    public ?string $content = null; // reguláris kifejezés; null: elég az egyszerű keresés
    /** @var array<string, true> csak ezek a keresés mappájából */
    public array $only;
    public ?int $minSize;
    public ?int $maxSize;
    public ?int $after;
    public ?int $before;
    public ?int $depth;
    public bool $without;

    public function __construct(string $mask, public string $text, string $json)
    {
        $options = json_decode($json !== '' ? $json : '{}', true);
        if (!is_array($options)) {
            throw new ApiError('Invalid parameter: options');
        }
        $number = fn(string $name): ?int => isset($options[$name]) ? (int) $options[$name] : null;
        $this->pattern = maskPattern($mask);
        $exclude = trim((string) ($options['exclude'] ?? ''));
        $this->exclude = $exclude === '' ? null : maskPattern($exclude);
        $this->only = array_fill_keys(array_map(strval(...), (array) ($options['only'] ?? [])), true);
        $this->minSize = $number('minSize');
        $this->maxSize = $number('maxSize');
        $this->after = $number('after');
        $this->before = $number('before');
        $this->depth = $number('depth');
        $this->without = !empty($options['without']);

        $case = !empty($options['case']);
        $word = !empty($options['word']);
        $regex = !empty($options['regex']);
        // ASCII szöveget és a nem UTF-8 bájtokat bájtonként keressük.
        $plain = !preg_match('/[\x80-\xff]/', $text) || !preg_match('//u', $text);
        if ($text === '' || ($plain && !$case && !$word && !$regex)) {
            return;
        }
        $source = $regex ? $text : preg_quote($text);
        if ($word) {
            $source = "(?<![\\p{L}\\p{N}_])(?:$source)(?![\\p{L}\\p{N}_])";
        }
        $this->content = "\x01$source\x01m" . ($case ? '' : 'i');
        if (@preg_match($this->content . 'u', '') === false) {
            throw new ApiError('Invalid regular expression');
        }
    }

    /** A név, a méret és az idő alapján jó-e. @param array<string, int> $stat */
    public function matches(string $name, bool $dir, array $stat): bool
    {
        return preg_match($this->pattern, $name) === 1
            && !($dir && ($this->text !== '' || $this->minSize !== null || $this->maxSize !== null))
            && ($this->minSize === null || $stat['size'] >= $this->minSize)
            && ($this->maxSize === null || $stat['size'] <= $this->maxSize)
            && ($this->after === null || $stat['mtime'] >= $this->after)
            && ($this->before === null || $stat['mtime'] <= $this->before);
    }
}

/**
 * Alt+F7: fájlok keresése név, tartalom, méret, idő szerint. Menet közben {"scan":"/mappa"}, találatonként
 * {"found":"/út","dir":false,"size":…,"time":…,"mode":…}, a végén {"done":true}. Az első üzenetben a "version":2
 * jelzi, hogy az options paramétert is érti.
 */
function findFiles(string $path, FindOptions $options): void
{
    if (!is_dir($path)) {
        throw new ApiError('Directory not found');
    }
    startStream();
    send(['version' => 2]);
    $last = 0.0;
    $found = 0;
    $top = rtrim($path, '/') ?: '/';
    $stack = [[$top, 0]];
    try {
        while ($stack) {
            [$dir, $depth] = array_pop($stack);
            heartbeat(['scan' => $dir], $last);
            $names = @scandir($dir);
            if ($names === false) {
                continue;
            }
            $subdirs = [];
            foreach ($names as $name) {
                if ($name === '.' || $name === '..' || ($depth === 0 && $options->only && !isset($options->only[$name]))
                    || ($options->exclude !== null && preg_match($options->exclude, $name))) {
                    continue;
                }
                $full = ($dir === '/' ? '' : $dir) . "/$name";
                $isDir = is_dir($full) && !is_link($full);
                if ($isDir && ($options->depth === null || $depth < $options->depth)
                    && !in_array(mountOf($full)['type'], PSEUDO_FILESYSTEMS, true)) {
                    $subdirs[] = [$full, $depth + 1];
                }
                $stat = @stat($full) ?: @lstat($full);
                if (!$stat || !$options->matches($name, $isDir, $stat)
                    || ($options->text !== '' && fileContains($full, $options, $last) !== !$options->without)) {
                    continue;
                }
                send(['found' => $full, 'dir' => $isDir, 'size' => $isDir ? 0 : $stat['size'], 'time' => $stat['mtime'], 'mode' => $stat['mode'] & 07777,
                    'owner' => ownerOf($stat)]);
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

/** Benne van-e a szöveg; null, ha a fájl nem olvasható. */
function fileContains(string $path, FindOptions $options, float &$last): ?bool
{
    if (!is_file($path) || !is_readable($path) || !($file = @fopen($path, 'r'))) {
        return null;
    }
    // A dokumentumokban a szövegüket nézzük; amelyik nem olvasható, annak a bájtjait.
    if (preg_match(TEXT_DOCUMENT, $path) && ($text = documentText($path)) !== null) {
        fclose($file);
        $file = fopen('php://temp', 'w+');
        fwrite($file, $text);
        rewind($file);
    }
    $tail = '';
    while (!feof($file)) {
        $data = $tail . fread($file, 1 << 20);
        heartbeat([], $last);
        if ($options->content === null) {
            if (stripos($data, $options->text) !== false) {
                return true;
            }
            $overlap = strlen($options->text) - 1;
            $tail = $overlap > 0 ? substr($data, -$overlap) : '';
            continue;
        }
        // Reguláris kifejezéssel egész sorokat nézünk; a végtelen hosszú sort (bináris fájl) kis átfedéssel daraboljuk.
        $end = feof($file) ? strlen($data) : strrpos($data, "\n");
        if ($end === false && strlen($data) < 4 << 20) {
            $tail = $data;
            continue;
        }
        $part = $end === false ? $data : substr($data, 0, $end);
        $tail = $end === false ? substr($data, -4096) : substr($data, $end);
        $found = @preg_match($options->content . 'u', $part);
        if ($found === false && preg_last_error() === PREG_BAD_UTF8_ERROR) {
            $found = @preg_match($options->content, $part);
        }
        if ($found) {
            return true;
        }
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

/** F3 egy videón vagy hangfájlon: a címe. @return array{url: string} */
function mediaAddress(string $path): array
{
    fclose(openFile($path));
    if (!isset(MEDIA_TYPES[strtolower(pathinfo($path, PATHINFO_EXTENSION))])) {
        throw new ApiError('Not a video or audio file');
    }

    return ['url' => 'api.php?' . http_build_query(['action' => 'media', 'path' => $path])];
}

/** A fájl egy darabja a böngésző lejátszójának. Kis darabok, hogy a megállított film ne foglaljon egy PHP-folyamatot. */
function sendMedia(string $path): void
{
    $type = MEDIA_TYPES[strtolower(pathinfo($path, PATHINFO_EXTENSION))] ?? null;
    if ($type === null) {
        throw new ApiError('Not a video or audio file');
    }
    $file = openFile($path);
    $size = fstat($file)['size'];
    $from = 0;
    $to = $size - 1;
    header("Content-Type: $type");
    header('X-Content-Type-Options: nosniff');
    header('Accept-Ranges: bytes');
    if (preg_match('/^bytes=(\d{0,18})-(\d{0,18})$/', $_SERVER['HTTP_RANGE'] ?? '', $m) && $m[1] . $m[2] !== '') {
        if ($m[1] === '') { // az utolsó ennyi bájt
            $from = max(0, $size - (int) $m[2]);
        } else {
            $from = (int) $m[1];
            $to = $m[2] === '' ? $to : min($to, (int) $m[2]);
        }
        $to = min($to, $from + MEDIA_PIECE - 1);
        if ($from > $to) {
            http_response_code(416);
            header("Content-Range: bytes */$size");
            return;
        }
        http_response_code(206);
        header("Content-Range: bytes $from-$to/$size");
    }
    header('Content-Length: ' . ($to - $from + 1));
    noTimeLimit();
    fseek($file, $from);
    for ($left = $to - $from + 1; $left > 0 && !connection_aborted(); $left -= strlen($data)) {
        $data = (string) fread($file, min($left, 1 << 18));
        if ($data === '') {
            return;
        }
        echo $data;
        flush();
    }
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
    header('X-File-Writable: ' . (is_writable($path) && (!serverReadOnly() || dirname($path) === configDir()) ? '1' : '0'));
    $data = (string) stream_get_contents($file);
    header('Content-Length: ' . strlen($data)); // ebből tudja a böngésző, ha félbeszakadt
    echo $data;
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
    if ($exists && onlyInPlace($target)) {
        rewriteFile($target, $data);
        clearstatcache();
        return ['time' => (int) filemtime($target), 'size' => (int) filesize($target)];
    }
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

/** A meglévő fájl új tartalma helyben; ha nem sikerül végigírni, a régi kerül vissza. */
function rewriteFile(string $path, string $data): void
{
    $file = @fopen($path, 'r+');
    if (!$file) {
        throw new ApiError(lastError());
    }
    flock($file, LOCK_EX);
    $old = (string) stream_get_contents($file);
    $write = function (string $text) use ($file): bool {
        return rewind($file) && @fwrite($file, $text) === strlen($text) && fflush($file) && ftruncate($file, strlen($text));
    };
    if (!$write($data)) {
        $write($old);
        throw new ApiError("The file couldn't be written completely");
    }
    fclose($file);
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
        'host' => hostName(),
        'user' => currentUser()['name'],
    ];
}

/** A Commander saját fájljainak helye; az egyfájlos változat maga keres egyet (single-stub.php). */
function configDir(): string
{
    return defined('SINGLE_FILE') ? singleConfigDir() : '/var/lib/commander';
}

/** Saját jelszava csak az egyfájlos változatnak van. A külön fájlokból álló ezért csak olvas, amíg a config.php mást nem mond. */
function alwaysReadOnly(): bool
{
    return !defined('SINGLE_FILE') && !(defined('FULL_ACCESS') && FULL_ACCESS === true);
}

/** Options / read-only server: be van-e kapcsolva. */
function serverReadOnly(): bool
{
    clearstatcache();

    return alwaysReadOnly() || is_file(configDir() . '/readonly');
}

/** Csak olvasható szerveren nem futhat, ami változtat; a Commander saját beállításai kivételek. */
function checkReadOnly(string $action): void
{
    if (alwaysReadOnly() && in_array($action, [...CHANGING_ACTIONS, 'readonly', 'clipcreate', 'clipremove'], true)) {
        throw new ApiError('This copy is read-only: it has no password of its own. Use commander.php, or see FULL_ACCESS in config.example.php');
    }
    if (!in_array($action, CHANGING_ACTIONS, true) || !serverReadOnly()) {
        return;
    }
    if ($action === 'save' && dirname(param('path')) === configDir() && in_array(basename(param('path')), OWN_FILES, true)) {
        return;
    }
    throw new ApiError('The server is read-only (Options menu)');
}

function hostName(): string
{
    return function_exists('gethostname') ? (string) gethostname() : (string) ($_SERVER['HTTP_HOST'] ?? '');
}

function makeConfigDir(): string
{
    if (!@is_dir(configDir())) {
        @mkdir(configDir(), 0700, true);
    }

    return configDir();
}

/** @return array{readonly: bool} */
function setReadOnly(bool $on): array
{
    $file = makeConfigDir() . '/readonly';
    if ($on ? @file_put_contents($file, "1\n") === false : serverReadOnly() && !@unlink($file)) {
        throw new ApiError(lastError());
    }

    return ['readonly' => serverReadOnly()];
}

/**
 * A Commander saját fájljainak helye (felhasználói menü, kiterjesztések, beállítások); fixed: a csak olvasás nem kapcsolható ki;
 * start: ahol az első megnyitáskor a panelek állnak. @return array<string, mixed>
 */
function setup(): array
{
    $user = currentUser();

    return ['readonly' => serverReadOnly(), 'fixed' => alwaysReadOnly(), 'single' => defined('SINGLE_FILE'), 'start' => defined('SINGLE_FILE') ? __DIR__ : '/',
        'config' => alwaysReadOnly() ? configDir() : makeConfigDir(), 'home' => $user['dir'], 'user' => $user['name'], 'host' => hostName()];
}
