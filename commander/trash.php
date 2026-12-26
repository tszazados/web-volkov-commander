<?php
declare(strict_types=1);

/*
 * A lomtár: az F8 ide teszi, amit törölnek, és innen minden visszahozható. A freedesktop.org szabványa szerint működik, tehát
 * ugyanaz, amit egy Linuxos gép fájlkezelője is mutat: files/név a tartalom, info/név.trashinfo a régi hely. A segédprogramban
 * ugyanez a helper/trash_unix.go. Egy fájl csak a saját fájlrendszerén lévő lomtárba kerülhet, mert odavinni átnevezés, nem másolás.
 */

const TRASH_INFO = '.trashinfo';
const TRASH_NAME = 200; // ennyi bájt marad a névből, hogy a .trashinfo és a sorszám is elférjen

/** A tétel nem mehet a lomtárba; véglegesen még törölhető. */
final class NoTrash extends RuntimeException {}

function userId(): int
{
    return function_exists('posix_geteuid') ? posix_geteuid() : (int) @fileowner('/proc/self');
}

/**
 * A lehetséges lomtárak: a felhasználóé, a Commander mappájában lévő (a webszerver felhasználójának sokszor nincs írható saját
 * mappája), és a megadott fájlrendszereké. A base: a gyökér, amelyhez képest a fájlok régi helye fel van írva.
 * @param list<string> $mounts @return list<array{path: string, base: string}>
 */
function trashPlaces(array $mounts): array
{
    $places = [
        ['path' => rtrim(currentUser()['dir'], '/') . '/.local/share/Trash', 'base' => ''],
        ['path' => configDir() . '/trash', 'base' => ''],
    ];
    foreach ($mounts as $mount) {
        $places[] = ['path' => rtrim($mount, '/') . '/.Trash-' . userId(), 'base' => $mount];
    }

    return $places;
}

/** Amelyik fájlrendszer gyökerében lehet lomtár. @return list<string> */
function trashMounts(): array
{
    return array_column(array_filter(mounts(), fn(array $mount) => !internalMount($mount) || $mount['path'] === '/'), 'path') ?: ['/'];
}

/** A weblap mappájában nem lehet: onnan bárki letölthetné, sőt futtathatná a törölt fájlokat. */
function insideWebsite(string $folder): bool
{
    $site = realpath((string) ($_SERVER['DOCUMENT_ROOT'] ?? ''));

    return $site !== false && $site !== '/' && ($_SERVER['DOCUMENT_ROOT'] ?? '') !== '' && str_starts_with("$folder/", "$site/");
}

/** Kész-e a lomtár mappája, és csak a miénk-e; ha hiányzik, elkészíti. */
function makeTrash(string $folder): bool
{
    foreach ([$folder, "$folder/files", "$folder/info"] as $path) {
        if (!@is_dir($path)) {
            @mkdir($path, 0700, true);
        }
        clearstatcache();
        $stat = @lstat($path);
        if (!$stat || is_link($path) || !is_dir($path) || $stat['uid'] !== userId() || ($stat['mode'] & 0022) || !is_writable($path)) {
            return false;
        }
    }

    return true;
}

/** Egy fájl vagy egy egész mappa a lomtárba. */
function trashItem(string $path): void
{
    clearstatcache();
    if (!@lstat($path)) {
        throw insideArchive($path) ? new NoTrash('There is no trash in an archive') : new ApiError('File not found');
    }
    $source = canonicalPath($path);
    $reason = 'There is no trash on this drive';
    $mount = mountOf($source)['path'] ?: '/';
    foreach (trashPlaces(in_array($mount, trashMounts(), true) ? [$mount] : []) as ['path' => $folder, 'base' => $base]) {
        $parent = $folder;
        while (!@is_dir($parent) && $parent !== '/' && $parent !== '.') {
            $parent = dirname($parent);
        }
        if (!@is_dir($parent) || !sameFilesystem($source, "$parent/x")) {
            continue;
        }
        $folder = rtrim((string) realpath($parent), '/') . substr($folder, strlen(rtrim($parent, '/')));
        if (str_starts_with("$source/", "$folder/")) {
            throw new NoTrash('It is already in the trash');
        }
        if (str_starts_with("$folder/", "$source/")) {
            throw new NoTrash('The trash itself is in this directory');
        }
        if (insideWebsite($folder)) {
            $reason = 'The trash would be inside the website, open to anybody';
            continue;
        }
        if (makeTrash($folder)) {
            putInTrash($source, $folder, $base);

            return;
        }
    }
    throw new NoTrash($reason);
}

function putInTrash(string $path, string $folder, string $base): void
{
    $name = basename($path);
    if (strlen($name) > TRASH_NAME) { // csonka UTF-8 betű ne maradjon a végén
        $name = (string) preg_replace('/[\xc0-\xff][\x80-\xbf]*$/D', '', substr($name, 0, TRASH_NAME));
    }
    $old = $base === '' ? $path : ltrim(substr($path, strlen(rtrim($base, '/'))), '/');
    $content = "[Trash Info]\nPath=" . str_replace('%2F', '/', rawurlencode($old)) . "\nDeletionDate=" . date('Y-m-d\TH:i:s') . "\n";
    for ($n = 1; $n < 100000; $n++) {
        $free = $n === 1 ? $name : "$name.$n";
        $info = "$folder/info/$free" . TRASH_INFO;
        if (is_link("$folder/files/$free") || file_exists("$folder/files/$free") || !($file = @fopen($info, 'x'))) {
            if (!file_exists("$folder/files/$free") && !is_link("$folder/files/$free") && !file_exists($info)) {
                throw new ApiError(lastError()); // nem a név foglalt
            }
            continue;
        }
        $written = @fwrite($file, $content) === strlen($content);
        fclose($file);
        if (!$written || !@rename($path, "$folder/files/$free")) {
            $problem = $written ? lastError() : "The file couldn't be written completely";
            @unlink($info);
            throw new ApiError($problem);
        }

        return;
    }
    throw new ApiError('The trash has too many files with this name');
}

/** A meglévő lomtárak. @return list<array{path: string, base: string}> */
function trashFolders(): array
{
    $found = [];
    foreach (trashPlaces(trashMounts()) as $place) {
        $stat = @stat($place['path'] . '/info');
        if ($stat && $stat['uid'] === userId() && ($real = realpath($place['path'])) !== false) { // ugyanaz a lemez több helyre is be lehet csatolva
            $found[$stat['dev'] . ':' . $stat['ino']] ??= ['path' => $real, 'base' => $place['base']];
        }
    }

    return array_values($found);
}

/** Ahol a fájl a törlése előtt volt; null, ha a leíró hibás. */
function trashOrigin(string $info, string $base): ?string
{
    $content = is_file($info) && !is_link($info) ? (string) @file_get_contents($info, length: 65536) : '';
    if (!preg_match('/^Path=(.+)$/m', $content, $m)) {
        return null;
    }
    $path = rawurldecode(trim($m[1]));

    return str_contains($path, "\0") || (!str_starts_with($path, '/') && $base === '') ? null : absolutePath($path[0] === '~' ? "./$path" : $path, $base ?: '/');
}

/** A lomtár tartalma; az id a fájl mostani helye. @return array{items: list<array<string, mixed>>} */
function trashList(): array
{
    $items = [];
    foreach (trashFolders() as ['path' => $folder, 'base' => $base]) {
        foreach (@scandir("$folder/info", SCANDIR_SORT_NONE) ?: [] as $file) {
            $id = "$folder/files/" . basename($file, TRASH_INFO);
            $stat = str_ends_with($file, TRASH_INFO) ? @lstat($id) : false;
            $path = $stat ? trashOrigin("$folder/info/$file", $base) : null;
            if ($path !== null) {
                $dir = is_dir($id) && !is_link($id);
                $items[] = ['id' => $id, 'path' => $path, 'dir' => $dir, 'size' => $dir ? 0 : $stat['size'], 'time' => (int) @filemtime("$folder/info/$file")];
            }
        }
    }

    return ['items' => $items];
}

/** Csak az jöhet, ami tényleg egy lomtárban van. @return array{info: string, path: string} a leírója és a régi helye */
function trashEntry(string $id): array
{
    static $folders = null;
    clearstatcache();
    foreach ($folders ??= trashFolders() as ['path' => $folder, 'base' => $base]) {
        $info = "$folder/info/" . basename($id) . TRASH_INFO;
        if (dirname($id) === "$folder/files" && !in_array(basename($id), ['.', '..'], true) && @lstat($id) && ($path = trashOrigin($info, $base)) !== null) {
            return ['info' => $info, 'path' => $path];
        }
    }
    throw new ApiError('It is not in the trash any more');
}

/** Vissza a régi helyére; ha a mappája azóta eltűnt, az is elkészül. */
function restoreItem(string $id, string $mode): void
{
    ['info' => $info, 'path' => $path] = trashEntry($id);
    if (is_link($path) || file_exists($path)) {
        if (is_dir($path) && !is_link($path)) {
            throw new ApiError('A directory with this name already exists');
        }
        if (is_dir($id) && !is_link($id)) {
            throw new ApiError('A file with this name already exists');
        }
        if ($mode === 'ask') {
            throw new FileExists();
        }
    }
    if (!is_dir(dirname($path)) && !@mkdir(dirname($path), recursive: true)) {
        throw new ApiError("Can't create the directory: " . lastError());
    }
    if (!sameFilesystem($id, $path)) {
        throw new ApiError('Its old place is on another drive now');
    }
    if (!@rename($id, $path)) {
        throw new ApiError(lastError());
    }
    @unlink($info);
}

/** Végleges törlés a lomtárból. @param Closure(int): void $report */
function purgeItem(string $id, Closure $report): void
{
    $info = trashEntry($id)['info'];
    removeTree($id, $report);
    @unlink($info);
}

/** @param Closure(int): void $report */
function removeTree(string $path, Closure $report): void
{
    $report(0);
    if (is_dir($path) && !is_link($path)) {
        if (!is_writable($path) || !is_readable($path)) { // a csak olvasható mappa is a miénk
            @chmod($path, 0700);
        }
        foreach (@scandir($path) ?: [] as $name) {
            if ($name !== '.' && $name !== '..') {
                removeTree("$path/$name", $report);
            }
        }
    }
    deleteItem($path);
}
