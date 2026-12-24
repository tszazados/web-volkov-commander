<?php
declare(strict_types=1);

/*
 * Átvitel a böngésző gépének helyi mappái és a szerver között. A műveletet a böngésző vezényli,
 * a szerver csak az egyes lépéseket végzi el: állapot, letöltés, darabos feltöltés, mappakészítés, törlés.
 */

/** Egy útvonal állapota; nem létezőnél exists: false. @return array{exists: bool, dir: bool, size: int, time: int} */
function statPath(string $path): array
{
    clearstatcache();
    $stat = @lstat($path);
    if (!$stat) {
        return ['exists' => false, 'dir' => false, 'size' => 0, 'time' => 0];
    }
    $dir = is_dir($path); // a mappára mutató link is: a másolás belé kerüljön, ne a helyére

    return ['exists' => true, 'dir' => $dir, 'size' => $dir ? 0 : (int) (@filesize($path) ?: 0), 'time' => (int) (@filemtime($path) ?: 0)];
}

/** Egy egész fájl nyersen, a méretével és az idejével a fejlécben. */
function downloadFile(string $path): void
{
    $file = openFile($path);
    $stat = fstat($file);
    set_time_limit(0);
    header('Content-Type: application/octet-stream');
    header("Content-Length: {$stat['size']}");
    header("X-File-Time: {$stat['mtime']}");
    while (!feof($file)) {
        echo fread($file, 1 << 20);
        flush();
        if (connection_aborted()) {
            return;
        }
    }
}

/** A feltöltés átmeneti fájlja a célmappában. */
function uploadTemporary(string $path, string $token): string
{
    if (!preg_match('/^[0-9a-f]{12,32}$/', $token)) {
        throw new ApiError('Invalid parameter: token');
    }

    if (onlyInPlace($path)) { // a mappába nem kerülhet; a végén a fájlt helyben írjuk felül
        return sys_get_temp_dir() . "/.commander-up-$token";
    }

    return dirname($path) . "/.commander-up-$token";
}

/**
 * Egy darab a feltöltésből. Átmeneti fájlba gyűlik, és az utolsó darabnál kapja meg a végleges nevét,
 * így megszakadáskor sem marad félkész fájl. Hozzáfűzésnél (append) egyenesen a célfájl végére megy.
 * @return array{size: int}
 */
function uploadPart(string $path, string $token, int $offset, string $mode, bool $last, string $time, string $data): array
{
    clearstatcache();
    $dir = dirname($path);
    if (!is_dir($dir) && !@mkdir($dir, recursive: true)) {
        throw new ApiError("Can't create the directory: " . lastError());
    }
    if (is_dir($path) && !is_link($path)) {
        throw new ApiError('A directory with this name already exists');
    }
    if ($mode === 'append') {
        $file = @fopen($path, 'a');
        if (!$file || @fwrite($file, $data) !== strlen($data) || !fflush($file)) {
            throw new ApiError($file ? "The file couldn't be written completely" : lastError());
        }
        return ['size' => (int) fstat($file)['size']];
    }

    $temporary = uploadTemporary($path, $token);
    if ($offset === 0) {
        removeAbandonedUploads(dirname($temporary));
    }
    $mask = umask(0077); // amíg nem kapja meg a végleges jogait, más ne olvashassa
    $file = @fopen($temporary, $offset === 0 ? 'x' : 'c');
    umask($mask);
    if (!$file) {
        throw new ApiError(is_writable(dirname($temporary)) ? lastError() : 'Permission denied');
    }
    try {
        fseek($file, 0, SEEK_END);
        if (ftell($file) !== $offset) {
            throw new ApiError('The upload lost a part');
        }
        if (@fwrite($file, $data) !== strlen($data) || !fflush($file)) {
            throw new ApiError("The file couldn't be written completely");
        }
        $size = (int) fstat($file)['size'];
        fclose($file);
        if ($last) {
            if (onlyInPlace($path)) {
                copyContents($temporary, $path, 'r+', fn(int $bytes) => null);
                if ($time !== '') {
                    @touch($path, (int) $time);
                }
                @unlink($temporary);
                return ['size' => $size];
            }
            @chmod($temporary, 0666 & ~umask());
            if ($time !== '') {
                @touch($temporary, (int) $time);
            }
            if (!@rename($temporary, $path)) {
                throw new ApiError(lastError());
            }
        }
    } catch (ApiError $e) {
        @unlink($temporary);
        throw $e;
    }

    return ['size' => $size];
}

/**
 * Ha a böngészőt feltöltés közben bezárták, az átmeneti fájl a mappában maradt. Ami egy órája nem nőtt,
 * az már biztosan nem folytatódik.
 */
function removeAbandonedUploads(string $dir): void
{
    foreach (glob("$dir/.commander-up-*", GLOB_NOSORT) ?: [] as $file) {
        if (is_file($file) && !is_link($file) && (int) @filemtime($file) < time() - 3600) {
            @unlink($file);
        }
    }
}

/** A megszakított feltöltés átmeneti fájlja. @return array{removed: bool} */
function abortUpload(string $path, string $token): array
{
    return ['removed' => @unlink(uploadTemporary($path, $token))];
}

/** Mappa, ha még nincs; a szülőivel együtt. @return array{path: string} */
function ensureDirectory(string $path): array
{
    clearstatcache();
    if (is_dir($path)) {
        return ['path' => $path];
    }
    if (file_exists($path) || is_link($path)) {
        throw new ApiError('A file with this name already exists');
    }
    if (!@mkdir($path, recursive: true)) {
        throw new ApiError(lastError());
    }

    return ['path' => $path];
}

/** Egy fájl vagy üres mappa törlése; emptied: csak ha a mappa kiürült. @return array{removed: bool} */
function removePath(string $path, bool $emptied): array
{
    if ($emptied) {
        clearstatcache();
        if (count(@scandir($path) ?: []) !== 2) {
            return ['removed' => false];
        }
    }
    deleteItem($path);

    return ['removed' => true];
}
