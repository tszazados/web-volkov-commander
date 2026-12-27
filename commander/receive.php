<?php
declare(strict_types=1);

/*
 * Feltöltési linkek: aki a címet ismeri, belépés nélkül feltölthet egy mappába, amíg a link le nem jár. A linkek a letöltésiekkel
 * együtt vannak (share.php), és ezek is csak az egyfájlos változatban (single-stub.php, receivePage).
 *
 * Itt idegenek írnak a szerverre, ezért: a mappa nem lehet a weblapon belül; a link egy megadott mennyiségnél többet nem fogad;
 * meglévő fájlt nem ír felül, és azt sem árulja el, hogy van olyan; a nevet a szerver szabja át úgy, hogy a fájl se rejtett, se a
 * webszerver által futtatható ne legyen; a hibaüzenetben pedig nincs útvonal.
 */

const RECEIVE_FILES = 1000; // egy link legfeljebb ennyi fájlt fogad
const RECEIVE_OPEN = 50; // ennyi félkész lehet egyszerre a mappában
const RECEIVE_PART = 8 << 20;
const RECEIVE_MOST = 1 << 40;
const RECEIVE_RESERVE = 256 << 20; // ennyi hely mindig maradjon a lemezen
const RECEIVE_NAME = 200; // bájt, hogy a sorszám is elférjen
/** Amit a webszerverek futtatnak; némelyik akkor is, ha a név közepén van (kep.php.jpg). */
const SERVER_PROGRAM = '/\.(?=(?:php\d*|phtml?|phps|pht|phar|[sj]html?|stm|asp|aspx|ashx|asmx|asa|cer|jspx?|cfm|cfc|cgi|fcgi|pl)(?:\.|$))/i';

/** Az idegennek szóló hiba; a többinek csak annyi látszik, hogy nem sikerült. */
final class Refused extends RuntimeException {}

/** A mappa valódi helye, ha idegenek is tölthetnek bele. */
function receivingFolder(string $path): string
{
    clearstatcache();
    $folder = realpath($path);
    if ($folder === false || !is_dir($folder)) {
        throw new ApiError('Directory not found');
    }
    if (insideWebsite($folder) || str_starts_with("$folder/", rtrim((string) realpath(__DIR__), '/') . '/')) {
        throw new ApiError('This directory is inside the website, where strangers could put programs or pages. Choose one outside');
    }
    $own = realpath(configDir());
    if ($own !== false && str_starts_with("$folder/", "$own/")) {
        throw new ApiError("The Commander's own files are in this directory");
    }
    if (!is_writable($folder)) {
        throw new ApiError('Permission denied');
    }

    return $folder;
}

/** @return array{id: string, kind: string, path: string, expires: int, count: int, bytes: int, limit: int} */
function shareUpload(string $path, int $hours, int $limit): array
{
    linkFolder(); // ahol nincsenek linkek, ott ez legyen a hiba
    if ($limit < 1 || $limit > RECEIVE_MOST) {
        throw new ApiError('Invalid parameter: limit');
    }

    return createLink('upload', receivingFolder($path), $hours, ['bytes' => 0, 'limit' => $limit]);
}

/** Amilyen néven egy idegen fájlja a mappába kerülhet. */
function receivedName(string $name): string
{
    $name = preg_replace(['#^.*[/\\\\]#su', '/[\x00-\x1f\x7f<>:"|?*]/u', '/[\x{200e}\x{200f}\x{202a}-\x{202e}\x{2066}-\x{2069}]/u'], ['', '_', ''], $name);
    if ($name === null) {
        throw new Refused('The name of the file is not valid');
    }
    $safe = preg_replace(['/^[\s.]+/u', '/[\s.]+$/u'], ['_', ''], trim($name));
    $renamed = preg_replace(SERVER_PROGRAM, '_', $safe);
    if ($renamed !== $safe && strrpos($renamed, '.') !== strrpos($safe, '.')) { // a végén volt
        $renamed .= '.txt';
    }
    $extension = preg_match('/.\K\.[^.\s]{1,16}$/u', $renamed, $m) ? $m[0] : '';
    $base = substr($renamed, 0, strlen($renamed) - strlen($extension));
    while (strlen($base) + strlen($extension) > RECEIVE_NAME) {
        $base = (string) preg_replace('/.$/su', '', $base);
    }

    return $base . $extension === '' ? 'unnamed' : $base . $extension;
}

/** A kész fájl a mappába, szabad néven. */
function placeReceived(string $temporary, string $folder, string $name, int $time): void
{
    $dot = preg_match('/.\K\.[^.]*$/u', $name, $m) ? strlen($name) - strlen($m[0]) : strlen($name);
    for ($i = 1; $i <= 2 * RECEIVE_FILES; $i++) {
        $target = "$folder/" . ($i === 1 ? $name : substr($name, 0, $dot) . " ($i)" . substr($name, $dot));
        $reserved = @fopen($target, 'x'); // így két egyszerre érkező sem írja felül egymást
        if (!$reserved) {
            clearstatcache();
            if (@lstat($target)) {
                continue;
            }
            break;
        }
        fclose($reserved);
        @chmod($temporary, 0666 & ~umask() & ~0111);
        if ($time > 0 && $time <= time()) {
            @touch($temporary, $time);
        }
        if (@rename($temporary, $target)) {
            return;
        }
        @unlink($target);
        break;
    }
    throw new ApiError(lastError());
}

/**
 * Egy darab egy idegen fájljából, vagy (body nélkül) az, hogy hol tart, illetve a visszavonása. Egy linken egyszerre egy kérés
 * dolgozik: a számláló és az átmeneti fájl így mindig egyezik.
 * @return array{size: int, done: bool}
 */
function receive(string $id, string $what, string $token, ?string $body): array
{
    if (!preg_match('/^[0-9a-f]{24}$/D', $token)) {
        throw new Refused('Invalid request');
    }
    $token = substr(hash_hmac('sha256', $token, $id), 0, 32); // más feltöltés átmeneti fájlját ne lehessen elérni

    return changeLink($id, function (array &$link) use ($what, $token, $body): array {
        if (($link['kind'] ?? '') !== 'upload') {
            throw new Refused('This link has expired');
        }
        $folder = receivingFolder($link['path']);
        if (serverReadOnly()) {
            throw new Refused('This link receives nothing now');
        }
        $temporary = uploadTemporary("$folder/x", $token);
        $size = fn(): int => is_file($temporary) && !is_link($temporary) ? (int) filesize($temporary) : 0;
        $have = $size();
        if (in_array($token, $link['done'] ?? [], true)) { // elkészült, csak a válasz veszett el
            return ['size' => 0, 'done' => true];
        }
        if ($what === 'state') {
            return ['size' => $have, 'done' => false];
        }
        if ($what === 'cancel') {
            @unlink($temporary);
            $link['bytes'] -= $have;
            return ['size' => 0, 'done' => false];
        }
        $offset = (int) param('offset');
        $end = $offset + strlen((string) $body);
        $name = receivedName(param('name'));
        if ($body === null || $offset < 0 || strlen($body) > RECEIVE_PART) {
            throw new Refused('Invalid request');
        }
        if ($link['count'] >= RECEIVE_FILES || ($offset === 0 && count(openUploads($folder)) >= RECEIVE_OPEN)) {
            throw new Refused('This link can receive no more files');
        }
        $free = diskSpace($folder)['free'];
        if ($link['bytes'] - $have + $end > $link['limit']) {
            throw new Refused('This link can receive no more: the file is larger than what is left of its limit');
        }
        if ($free > 0 && $free - strlen($body) < RECEIVE_RESERVE) {
            throw new Refused('There is no more space on the server');
        }
        $done = false;
        try {
            uploadPart("$folder/x", $token, $offset, 'new', false, '', param('again') === '1', $body);
            if (param('last') === '1') {
                placeReceived($temporary, $folder, $name, (int) param('time'));
                $done = true;
                $link['count']++;
                $link['done'] = array_slice([...($link['done'] ?? []), $token], -RECEIVE_OPEN);
            }
        } finally {
            clearstatcache();
            $link['bytes'] += ($done ? $end : $size()) - $have;
        }

        return ['size' => $end, 'done' => $done];
    }) ?? throw new Refused('This link has expired');
}
