<?php
declare(strict_types=1);

/*
 * Ideiglenes letöltési linkek: aki a címet ismeri, belépés nélkül letölthet egy fájlt, amíg a link le nem jár.
 * Csak az egyfájlos változatban van, mert az maga dönti el, mihez kell bejelentkezni (single-stub.php, sharedFile). A külön
 * fájlok elé a webszerver kér jelszót.
 * Egy link egy fájl a configDir()/links mappában, a neve a link véletlen kulcsa. A jelszó cseréjével mind megszűnik.
 * Ugyanitt vannak a mappák letöltési (give.php) és feltöltési linkjei is (receive.php).
 */

const LINKS_MOST = 200;
const LINK_HOURS = 31 * 24;

function linkFolder(): string
{
    if (!defined('SINGLE_FILE')) {
        throw new ApiError('Only commander.php can make such links: these separate files have no login of their own');
    }

    return configDir() . '/links';
}

/** Amelyik bejelentkezéshez a linkek tartoznak. */
function linkOwner(): string
{
    return hash_hmac('sha256', 'links', LOGIN_KEY . LOGIN_HASH);
}

/** Egy érvényes link adatai; a lejártat törli. @return array{id: string, kind: string, path: string, expires: int, count: int, bytes?: int, limit?: int}|null */
function sharedLink(string $id): ?array
{
    if (!preg_match('/^[0-9a-f]{32}$/D', $id)) {
        return null;
    }
    $file = linkFolder() . "/$id";
    $open = @fopen($file, 'r');
    if (!$open || !flock($open, LOCK_SH)) { // a számlálói helyben íródnak át
        return null;
    }
    $link = json_decode((string) stream_get_contents($open), true);
    fclose($open);
    if (!is_array($link)) {
        return null;
    }
    if (!linkValid($link)) {
        @unlink($file);
        return null;
    }
    $numbers = array_map(intval(...), array_intersect_key($link, ['expires' => 0, 'count' => 0, 'bytes' => 0, 'limit' => 0]));

    return ['id' => $id, 'kind' => (string) ($link['kind'] ?? 'download'), 'path' => (string) $link['path']] + $numbers; // a kind a 0.23-ig hiányzott
}

/** @param array<string, mixed> $link */
function linkValid(array $link): bool
{
    return ($link['expires'] ?? 0) > time() && hash_equals(linkOwner(), (string) ($link['owner'] ?? ''));
}

/** @return array{links: list<array{id: string, kind: string, path: string, expires: int, count: int, missing: bool}>} */
function shareList(): array
{
    $links = array_filter(array_map(fn(string $file) => sharedLink(basename($file)), glob(linkFolder() . '/*') ?: []));
    usort($links, fn(array $a, array $b) => $a['expires'] <=> $b['expires']);
    $there = fn(array $link) => match ($link['kind']) {
        'upload' => is_dir($link['path']) && is_writable($link['path']),
        'folder' => is_dir($link['path']) && is_readable($link['path']),
        default => is_file($link['path']) && is_readable($link['path']),
    };

    return ['links' => array_map(fn(array $link) => $link + ['missing' => !$there($link)], $links)];
}

/** @return array{id: string, kind: string, path: string, expires: int, count: int} */
function shareCreate(string $path, int $hours): array
{
    linkFolder(); // ahol nincsenek linkek, ott ez legyen a hiba
    fclose(openFile($path)); // csak olyan fájl, amit le is lehet majd tölteni
    if (ownFile((string) realpath($path))) {
        throw new ApiError("This is the Commander's own file: whoever reads it could log in");
    }

    return createLink('download', $path, $hours);
}

/** @param array<string, int> $more @return array<string, mixed> */
function createLink(string $kind, string $path, int $hours, array $more = []): array
{
    if ($hours < 1 || $hours > LINK_HOURS) {
        throw new ApiError('Invalid parameter: hours');
    }
    if (count(shareList()['links']) >= LINKS_MOST) {
        throw new ApiError('Too many links; end some of them first');
    }
    $folder = linkFolder();
    makeConfigDir();
    if (!is_dir($folder) && !@mkdir($folder, 0700)) {
        throw new ApiError("Can't create $folder");
    }
    $link = ['kind' => $kind, 'path' => $path, 'expires' => time() + $hours * 3600, 'count' => 0] + $more;
    $id = bin2hex(random_bytes(16));
    $data = json_encode($link + ['owner' => linkOwner()], JSON_THROW_ON_ERROR | JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES);
    $mask = umask(0077);
    $written = @file_put_contents("$folder/$id", $data);
    umask($mask);
    if ($written !== strlen($data)) {
        @unlink("$folder/$id");
        throw new ApiError("Can't write into $folder");
    }

    return ['id' => $id] + $link;
}

/** @return array{removed: bool} */
function shareRemove(string $id): array
{
    return ['removed' => preg_match('/^[0-9a-f]{32}$/D', $id) && @unlink(linkFolder() . "/$id")];
}

/**
 * Egy link adatainak módosítása; közben más nem nyúl hozzá. Helyben írja át: ha közben megszüntették, a link ne jöjjön vissza.
 * @template T @param Closure(array<string, mixed>): T $change @return T|null null, ha már nem érvényes
 */
function changeLink(string $id, Closure $change): mixed
{
    $file = @fopen(linkFolder() . "/$id", 'r+');
    if (!$file || !flock($file, LOCK_EX)) {
        return null;
    }
    $before = (string) stream_get_contents($file);
    $link = json_decode($before, true);
    if (!is_array($link) || !linkValid($link) || !fstat($file)['nlink']) {
        return null;
    }
    try {
        return $change($link);
    } finally { // hiba után is: a számlálók addigra igazak
        $after = json_encode($link, JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES | JSON_INVALID_UTF8_SUBSTITUTE);
        if ($after !== $before) {
            rewind($file);
            ftruncate($file, 0);
            fwrite($file, (string) $after);
        }
        fclose($file);
    }
}

/** A megosztott fájl letöltése. @param resource $file */
function sendShared($file, string $id, string $name): void
{
    $stat = fstat($file);
    sendDownload($id, $name, $stat['size'], "{$stat['mtime']}-{$stat['size']}", function (int $from, int $length) use ($file): void {
        fseek($file, $from);
        for ($left = $length; $left > 0 && !connection_aborted(); $left -= strlen($data)) {
            $data = (string) fread($file, min($left, 1 << 18));
            if ($data === '') {
                return;
            }
            echo $data;
            flush();
        }
    });
}

/**
 * Egy letöltés a linkről; ami megszakadt, folytatható, ha a tartalom közben nem változott.
 * @param string $tag másik tartalomnak más @param Closure(int, int): void $write a tartalom egy része: honnan, mennyi
 */
function sendDownload(string $id, string $name, int $size, string $tag, Closure $write): void
{
    $tag = "\"$tag\"";
    $from = 0;
    $to = $size - 1;
    header('Content-Type: application/octet-stream'); // sosem jeleníti meg: egy idegen HTML-fájl itt a Commander nevében futna
    header("Content-Security-Policy: default-src 'none'; sandbox");
    header('Content-Disposition: attachment; filename="' . preg_replace('/[^A-Za-z0-9._ -]/', '_', $name) . "\"; filename*=UTF-8''" . rawurlencode($name));
    header('Accept-Ranges: bytes');
    header("ETag: $tag");
    if (preg_match('/^bytes=(\d{1,18})-(\d{0,18})$/', $_SERVER['HTTP_RANGE'] ?? '', $m) && ($_SERVER['HTTP_IF_RANGE'] ?? $tag) === $tag) {
        $from = (int) $m[1];
        $to = $m[2] === '' ? $to : min($to, (int) $m[2]);
        if ($from > $to) {
            http_response_code(416);
            header("Content-Range: bytes */$size");
            return;
        }
        http_response_code(206);
        header("Content-Range: bytes $from-$to/$size");
    }
    setting('zlib.output_compression', '0');
    header('Content-Length: ' . ($to - $from + 1));
    if (($_SERVER['REQUEST_METHOD'] ?? '') === 'HEAD') {
        return;
    }
    if ($from === 0) {
        changeLink($id, function (array &$link): void {
            $link['count'] = (int) ($link['count'] ?? 0) + 1;
        });
    }
    noTimeLimit();
    $write($from, $to - $from + 1);
}
