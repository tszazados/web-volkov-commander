<?php
declare(strict_types=1);

/*
 * Mappák letöltési linkjei: aki a címet ismeri, belépés nélkül megnézheti, mi van a mappában, és letöltheti fájlonként, vagy az
 * egészet egy zipben. A linkek a többivel együtt vannak (share.php), és ezek is csak az egyfájlos változatban (single-stub.php,
 * givePage).
 *
 * Az idegen csak azt láthatja, ami tényleg a mappában van: a szimbolikus linkek kivezetnének belőle, ezért kimaradnak. A rejtett
 * fájlok is (.env, .git, .htpasswd…), mert a tulajdonos sem látja mindig, hogy ott vannak, és a Commander saját fájljai: aki azokat
 * elolvassa, beléphet.
 *
 * A zip tömörítetlen, és menet közben készül: nem kell hozzá se hely, se program. Mivel a mérete és minden bájtja előre
 * meghatározott, a megszakadt letöltés itt is folytatható.
 */

const GIVE_MOST = 100_000; // ennél több tétel nem fér egy zipbe: a jegyzékük a memóriában van

/** A Commander saját fájlja-e: a linkek és a beállítások mappája, vagy amiben a jelszó van. @param string $path valódi hely */
function ownFile(string $path): bool
{
    static $folder = null, $files = null;
    $folder ??= (string) realpath(configDir());
    $files ??= [realpath(__FILE__), realpath(loginFile())];

    return ($folder !== '' && str_starts_with("$path/", "$folder/")) || in_array($path, $files, true);
}

/** A mappa valódi helye, ha mások is megnézhetik. */
function givenFolder(string $path): string
{
    clearstatcache(true);
    $folder = realpath($path);
    if ($folder === false || !is_dir($folder)) {
        throw new ApiError('Directory not found');
    }
    if ($folder === '/') {
        throw new ApiError("The whole server can't have a link. Choose a directory");
    }
    if (ownFile($folder)) {
        throw new ApiError("The Commander's own files are in this directory");
    }
    if (!is_readable($folder)) {
        throw new ApiError('Permission denied');
    }

    return $folder;
}

/** A programs: van benne olyan, amit a webszerver futtatna; a forrását, a benne lévő jelszavakkal, így bárki olvashatja. @return array<string, mixed> */
function shareFolder(string $path, int $hours): array
{
    linkFolder(); // ahol nincsenek linkek, ott ez legyen a hiba
    $folder = givenFolder($path);
    $items = [];
    givenTree($folder, '', $items);
    $programs = array_filter($items, fn(array $item) => !$item['dir'] && preg_match(SERVER_PROGRAM, $item['name']));

    return createLink('folder', $folder, $hours) + ['programs' => (bool) $programs];
}

/** Egy mappából annyi, amennyi az idegenre tartozik; a mappák elöl. @return list<array{path: string, name: string, dir: bool, size: int, time: int, run: bool}> */
function givenItems(string $folder): array
{
    $items = [];
    foreach (@scandir($folder) ?: [] as $name) {
        $path = "$folder/$name";
        $stat = $name[0] === '.' || ownFile($path) ? false : @lstat($path);
        $kind = $stat ? $stat['mode'] & 0170000 : 0;
        if (($kind === 0040000 || $kind === 0100000) && is_readable($path)) {
            $dir = $kind === 0040000;
            $items[] = ['path' => $path, 'name' => $name, 'dir' => $dir, 'size' => $dir ? 0 : $stat['size'], 'time' => $stat['mtime'], 'run' => ($stat['mode'] & 0111) !== 0];
        }
    }
    usort($items, fn(array $a, array $b) => $b['dir'] <=> $a['dir'] ?: strnatcasecmp($a['name'], $b['name']));

    return $items;
}

/** A megosztott mappán belüli hely; null, ha olyat kérnek, ami a lapon nem látszana. */
function givenPlace(string $folder, string $inside): ?string
{
    if ($inside === '') {
        return $folder;
    }
    foreach (explode('/', $inside) as $part) {
        if ($part === '' || $part[0] === '.') {
            return null;
        }
    }
    $path = "$folder/$inside";

    return realpath($path) === $path && !ownFile($path) ? $path : null; // amiben link van, annak más a valódi helye
}

/** A mappa minden tétele, a neve elé a prefix kerül. @param list<array<string, mixed>> $items ide @return bool az összes-e */
function givenTree(string $folder, string $prefix, array &$items): bool
{
    foreach (givenItems($folder) as $item) {
        if (count($items) >= GIVE_MOST) {
            return false;
        }
        $items[] = ['name' => $prefix . $item['name']] + $item;
        if ($item['dir'] && !givenTree($item['path'], "$prefix{$item['name']}/", $items)) {
            return false;
        }
    }

    return true;
}

/**
 * Egy tömörítetlen zip. A $put a zip saját részeit kapja, a $content egy fájl tartalmát teszi ki, és a CRC-32 összegét adja vissza:
 * így ugyanez számolja ki a méretét is. Az összeg csak a tartalom után derül ki, ezért utána áll.
 * @param list<array{name: string, dir: bool, size: int, time: int, run: bool}> $items
 * @param Closure(string): void $put @param Closure(array<string, mixed>): int $content
 */
function writeZip(array $items, Closure $put, Closure $content): void
{
    $most = 0xFFFFFFFF; // ami ennyi vagy több, az a zip64 mezőibe kerül
    $directory = '';
    $at = 0;
    foreach ($items as $item) {
        $size = $item['size'];
        $name = strtr($item['name'], '\\', '_') . ($item['dir'] ? '/' : ''); // a Windowson a \ is mappát jelentene
        $big = $size >= $most;
        $far = $at >= $most;
        $flags = ($size ? 0x0008 : 0) | (preg_match('//u', $name) ? 0x0800 : 0);
        $time = max(315619200, min($item['time'], 0x7FFFFFFF)); // a zip 1980-nal kezdődik
        [$year, $month, $day, $hour, $minute, $second] = array_map(intval(...), explode(' ', date('Y n j G i s', $time)));
        $clock = pack('vv', $hour << 11 | $minute << 5 | $second >> 1, ($year - 1980) << 9 | $month << 5 | $day);
        $exact = pack('vvCV', 0x5455, 5, 1, $time);

        $extra = $exact . ($big ? pack('vvPP', 1, 16, 0, 0) : '');
        $header = pack('Vvvv', 0x04034b50, $big ? 45 : 20, $flags, 0) . $clock
            . pack('VVVvv', 0, $big ? $most : 0, $big ? $most : 0, strlen($name), strlen($extra)) . $name . $extra;
        $put($header);
        $sum = $size ? $content($item) : 0;
        $after = $size ? pack($big ? 'VVPP' : 'VVVV', 0x08074b50, $sum, $size, $size) : '';
        $put($after);

        $wide = ($big ? pack('PP', $size, $size) : '') . ($far ? pack('P', $at) : '');
        $extra = $exact . ($wide === '' ? '' : pack('vv', 1, strlen($wide)) . $wide);
        $rights = $item['dir'] ? 0040755 << 16 | 0x10 : ($item['run'] ? 0100755 : 0100644) << 16;
        $directory .= pack('Vvvvv', 0x02014b50, 3 << 8 | 45, $big || $far ? 45 : 20, $flags, 0) . $clock
            . pack('VVVvvvvvVV', $sum, min($size, $most), min($size, $most), strlen($name), strlen($extra), 0, 0, 0, $rights, min($at, $most)) . $name . $extra;
        $at += strlen($header) + $size + strlen($after);
    }
    $count = count($items);
    $length = strlen($directory);
    $put($directory);
    if ($count >= 0xFFFF || $at >= $most) {
        $put(pack('VPvvVVPPPP', 0x06064b50, 44, 3 << 8 | 45, 45, 0, 0, $count, $count, $length, $at) . pack('VVPV', 0x07064b50, 0, $at + $length, 1));
    }
    $put(pack('VvvvvVVv', 0x06054b50, 0, 0, min($count, 0xFFFF), min($count, 0xFFFF), $length, min($at, $most), 0));
}

/**
 * A mappa egy zipben. Folytatáskor a már letöltött részt is végigolvassa, mert az összegek kellenek a végére, de nem küldi el.
 * @param list<array<string, mixed>> $items
 */
function sendZip(array $items, string $id, string $name): void
{
    $total = 0;
    writeZip($items, function (string $data) use (&$total): void {
        $total += strlen($data);
    }, function (array $item) use (&$total): int {
        $total += $item['size'];
        return 0;
    });
    $tag = hash_init('sha256');
    foreach ($items as $item) {
        hash_update($tag, "{$item['name']}\0{$item['size']} {$item['time']} " . (int) $item['run'] . "\n");
    }

    sendDownload($id, "$name.zip", $total, substr(hash_final($tag), 0, 32), function (int $from, int $length) use ($items): void {
        $at = 0;
        $waiting = 0;
        $end = $from + $length;
        $put = function (string $data) use (&$at, &$waiting, $from, $end): void {
            $skip = max(0, $from - $at);
            $piece = substr($data, $skip, max(0, $end - $at - $skip));
            $at += strlen($data);
            echo $piece;
            $waiting += strlen($piece);
            if ($waiting >= 1 << 18) {
                $waiting = 0;
                flush();
            }
            if ($at >= $end || connection_aborted()) {
                throw new Aborted();
            }
        };
        try {
            writeZip($items, $put, function (array $item) use ($put): int {
                clearstatcache(true); // a letöltés sokáig tarthat: ami közben linkké vált, az már kivezetne
                $file = realpath($item['path']) === $item['path'] ? @fopen($item['path'], 'r') : false;
                $sum = hash_init('crc32b');
                for ($left = $item['size']; $left > 0; $left -= strlen($data)) {
                    $data = $file ? (string) fread($file, min($left, 1 << 18)) : '';
                    if ($data === '') { // közben megrövidült vagy eltűnt: a letöltés félbemarad, hogy ne hibás fájl legyen belőle
                        throw new Aborted();
                    }
                    hash_update($sum, $data);
                    $put($data);
                }

                return (int) hexdec(hash_final($sum));
            });
        } catch (Aborted) {
            // elment, ami kellett, vagy már nincs kinek küldeni
        }
    });
}
