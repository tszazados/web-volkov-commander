<?php
declare(strict_types=1);

/*
 * Átvitel a böngésző gépének helyi mappái és a szerver között. A műveletet a böngésző vezényli,
 * a szerver csak az egyes lépéseket végzi el: állapot, letöltés, darabos feltöltés, mappakészítés, törlés.
 */

const UPLOAD_KEPT = 24 * 3600;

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

/** Egy egész fájl nyersen, a méretével és az idejével a fejlécben; megszakadás után az offset-től folytatva. */
function downloadFile(string $path, int $offset): void
{
    $file = openFile($path);
    $stat = fstat($file);
    if ($offset < 0 || $offset > $stat['size']) {
        throw new ApiError('Invalid parameter: offset');
    }
    fseek($file, $offset);
    noTimeLimit();
    header('Content-Type: application/octet-stream');
    header('Content-Length: ' . ($stat['size'] - $offset));
    header("X-File-Time: {$stat['mtime']}");
    header("X-File-Offset: $offset");
    while (!feof($file)) {
        echo fread($file, 1 << 20);
        flush();
        if (connection_aborted()) {
            return;
        }
    }
}

/** A kérés törzse. Ha menet közben szakadt meg, a PHP az elejét még odaadja: abból csonka fájl lenne. */
function requestBody(): string
{
    $data = (string) file_get_contents('php://input');
    $length = $_SERVER['CONTENT_LENGTH'] ?? '';
    if ($length !== '' && (int) $length !== strlen($data)) {
        throw new ApiError('The upload was interrupted');
    }

    return $data;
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
 * Az again: ugyanez a darab egyszer már elindult, de a böngésző nem kapott rá választ. Lehet, hogy egy része, vagy az
 * egész megérkezett, sőt a fájl már el is készült: ez is siker.
 * @return array{size: int}
 */
function uploadPart(string $path, string $token, int $offset, string $mode, bool $last, string $time, bool $again, string $data): array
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
    $file = is_link($temporary) ? false : @fopen($temporary, $offset === 0 && !$again ? 'x' : 'c');
    umask($mask);
    if (!$file) {
        throw new ApiError(is_writable(dirname($temporary)) ? lastError() : 'Permission denied');
    }
    $total = $offset + strlen($data);
    fseek($file, 0, SEEK_END);
    $end = ftell($file);
    if ($end !== $offset && !($again && $end > $offset && $end <= $total)) {
        if ($end === 0) { // csak most jött létre
            @unlink($temporary);
            if ($again && $last && uploadFinished($path, $total, $time)) {
                return ['size' => $total];
            }
        }
        throw new ApiError('The upload lost a part'); // ami megvan, az marad: egy elkésett kérés ne vigye el a folytatást
    }
    try {
        fseek($file, $offset);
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

/** A már a helyére került fájl az-e, amelyiknek az utolsó darabja most újra megjött. */
function uploadFinished(string $path, int $size, string $time): bool
{
    clearstatcache();

    return is_file($path) && filesize($path) === $size && ($time === '' || abs((int) filemtime($path) - (int) $time) <= 2);
}

/**
 * Ha a feltöltés megszakadt, vagy közben bezárták a böngészőt, az átmeneti fájl a mappában marad, és a következő
 * másolás onnan folytatja. Ami egy napja nem nőtt, azt már nem várjuk.
 */
function removeAbandonedUploads(string $dir): void
{
    foreach (openUploads($dir) as $file) {
        if (is_file($file) && !is_link($file) && (int) @filemtime($file) < time() - UPLOAD_KEPT) {
            @unlink($file);
        }
    }
}

/** A félkész feltöltések egy mappában. @return list<string> */
function openUploads(string $dir): array
{
    $names = array_filter(@scandir($dir, SCANDIR_SORT_NONE) ?: [], fn(string $name) => str_starts_with($name, '.commander-up-'));

    return array_values(array_map(fn(string $name) => "$dir/$name", $names));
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
