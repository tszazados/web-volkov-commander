<?php
declare(strict_types=1);

/*
 * A telefonos vágólap csatornái. A postaláda (clip/box.php) jelszó nélkül elérhető, ezért csak olyan
 * csatornákat ismer, amelyeket innen, a bejelentkezés mögül hoztak létre.
 */

const CLIP_CHANNELS = 20;

function clipRoot(): string
{
    $root = getenv('COMMANDER_CLIP_DIR') ?: makeConfigDir() . '/clip';
    if (!is_dir($root) && !@mkdir($root, 0700)) {
        throw new ApiError("Can't create $root: create " . dirname($root) . ' and make it writable for PHP');
    }

    return $root;
}

function clipParam(string $name, int $digits): string
{
    $value = param($name);
    if (!preg_match("/^[0-9a-f]{{$digits}}$/D", $value)) {
        throw new ApiError("Invalid parameter: $name");
    }

    return $value;
}

/** A csatorna, ha még nincs, és egy egyszer elvihető ajánlat az új telefonnak. @return array<string, bool> */
function clipCreate(): array
{
    $root = clipRoot();
    $channel = "$root/channel-" . clipParam('channel', 32);
    $key = clipParam('key', 64);
    $offer = "$root/offer-" . clipParam('offer', 32);
    $blob = base64_decode(param('blob'), true);
    if ($blob === false || $blob === '' || strlen($blob) > 4096) {
        throw new ApiError('Invalid parameter: blob');
    }
    foreach (glob("$root/offer-*") ?: [] as $old) {
        if (time() - (int) @filemtime($old) > 600) {
            @unlink($old);
        }
    }
    if (!is_dir($channel) && count(glob("$root/channel-*") ?: []) >= CLIP_CHANNELS) {
        throw new ApiError('Too many phone connections; disconnect one first');
    }
    if ((!is_dir($channel) && !@mkdir($channel, 0700))
        || @file_put_contents("$channel/key", $key) === false || @file_put_contents($offer, $blob) === false) {
        throw new ApiError("Can't write into $root");
    }

    return ['created' => true];
}

/** Elvitte-e már a telefon az ajánlatot. @return array<string, bool> */
function clipOffer(): array
{
    return ['waiting' => is_file(clipRoot() . '/offer-' . clipParam('offer', 32))];
}

/** @return array<string, bool> */
function clipRemove(): array
{
    $channel = clipRoot() . '/channel-' . clipParam('channel', 32);
    foreach (glob("$channel/*") ?: [] as $file) {
        @unlink($file);
    }
    @rmdir($channel);

    return ['removed' => true];
}
