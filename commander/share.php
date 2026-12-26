<?php
declare(strict_types=1);

/*
 * Ideiglenes letöltési linkek: aki a címet ismeri, belépés nélkül letölthet egy fájlt, amíg a link le nem jár.
 * Csak az egyfájlos változatban van, mert az maga dönti el, mihez kell bejelentkezni (single-stub.php, sharedFile). A külön
 * fájlok elé a webszerver kér jelszót.
 * Egy link egy fájl a configDir()/links mappában, a neve a link véletlen kulcsa. A jelszó cseréjével mind megszűnik.
 */

const LINKS_MOST = 200;
const LINK_HOURS = 31 * 24;

function linkFolder(): string
{
    if (!defined('SINGLE_FILE')) {
        throw new ApiError('Only commander.php can make download links: these separate files have no login of their own');
    }

    return configDir() . '/links';
}

/** Amelyik bejelentkezéshez a linkek tartoznak. */
function linkOwner(): string
{
    return hash_hmac('sha256', 'links', LOGIN_KEY . LOGIN_HASH);
}

/** Egy érvényes link adatai; a lejártat törli. @return array{id: string, path: string, expires: int, count: int}|null */
function sharedLink(string $id): ?array
{
    if (!preg_match('/^[0-9a-f]{32}$/D', $id)) {
        return null;
    }
    $file = linkFolder() . "/$id";
    $open = @fopen($file, 'r');
    if (!$open || !flock($open, LOCK_SH)) { // a letöltések száma helyben íródik át
        return null;
    }
    $link = json_decode((string) stream_get_contents($open), true);
    fclose($open);
    if (!is_array($link)) {
        return null;
    }
    if (($link['expires'] ?? 0) <= time() || !hash_equals(linkOwner(), (string) ($link['owner'] ?? ''))) {
        @unlink($file);
        return null;
    }

    return ['id' => $id, 'path' => (string) $link['path'], 'expires' => (int) $link['expires'], 'count' => (int) $link['count']];
}

/** @return array{links: list<array{id: string, path: string, expires: int, count: int, missing: bool}>} */
function shareList(): array
{
    $links = array_filter(array_map(fn(string $file) => sharedLink(basename($file)), glob(linkFolder() . '/*') ?: []));
    usort($links, fn(array $a, array $b) => $a['expires'] <=> $b['expires']);

    return ['links' => array_map(fn(array $link) => $link + ['missing' => !is_file($link['path']) || !is_readable($link['path'])], $links)];
}

/** @return array{id: string, path: string, expires: int, count: int} */
function shareCreate(string $path, int $hours): array
{
    fclose(openFile($path)); // csak olyan fájl, amit le is lehet majd tölteni
    if ($hours < 1 || $hours > LINK_HOURS) {
        throw new ApiError('Invalid parameter: hours');
    }
    if (count(shareList()['links']) >= LINKS_MOST) {
        throw new ApiError('Too many download links; end some of them first');
    }
    $folder = linkFolder();
    makeConfigDir();
    if (!is_dir($folder) && !@mkdir($folder, 0700)) {
        throw new ApiError("Can't create $folder");
    }
    $link = ['path' => $path, 'expires' => time() + $hours * 3600, 'count' => 0];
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

/** Még egy letöltés. Helyben írja át: ha közben megszüntették, a link ne jöjjön vissza. */
function countDownload(string $id): void
{
    $file = @fopen(linkFolder() . "/$id", 'r+');
    if (!$file || !flock($file, LOCK_EX)) {
        return;
    }
    $link = json_decode((string) stream_get_contents($file), true);
    if (is_array($link)) {
        $link['count'] = (int) ($link['count'] ?? 0) + 1;
        rewind($file);
        ftruncate($file, 0);
        fwrite($file, json_encode($link, JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES | JSON_INVALID_UTF8_SUBSTITUTE));
    }
    fclose($file);
}

/** A megosztott fájl letöltése; a megszakadt letöltés folytatható, ha a fájl közben nem változott. @param resource $file */
function sendShared($file, string $id, string $name): void
{
    $stat = fstat($file);
    $size = $stat['size'];
    $tag = "\"{$stat['mtime']}-$size\"";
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
        countDownload($id);
    }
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
