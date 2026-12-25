<?php
declare(strict_types=1);

/*
 * A telefon és a PC közös vágólapjának postaládája. Ez a mappa (clip/) az, amelyik az Apache jelszava nélkül is
 * elérhető, ezért önmagában áll: a Commander más részét nem tölti be, és csak a saját mappájába ír.
 *
 *   a=hello                 elérhető-e
 *   a=put                   új tartalom (a kérés törzse); mindig csak az utolsó marad meg
 *   a=wait after=N          az N utáni tartalom, amit nem ez az eszköz tett be; ha nincs, 25 másodpercig vár
 *   a=offer                 a párosítás adatai, egyszer
 *
 * A csatornát a bejelentkezett Commander hozza létre (api.php, clip.php). A tartalmat a küldő titkosítja, a
 * kulcsát a szerver sosem látja; a belépéshez való kulcsnak is csak a lenyomata van itt.
 */

const CLIP_LIMIT = 24 << 20;
const CLIP_WAIT = 25;
const CLIP_KEEP = 600;

function answer(int $status, ?array $data = null): never
{
    http_response_code($status);
    header('Content-Type: application/json; charset=utf-8');
    if ($data !== null) {
        echo json_encode($data);
    }
    exit;
}

function field(string $name, string $pattern): string
{
    $value = $_SERVER["HTTP_X_CLIP_$name"] ?? '';
    if (!is_string($value) || !preg_match($pattern, $value)) {
        answer(403, ['error' => 'Forbidden']);
    }

    return $value;
}

header('Cache-Control: no-store');
header('X-Content-Type-Options: nosniff');
$action = $_GET['a'] ?? '';
if ($action === 'hello') {
    answer(200, ['clip' => 1]);
}
if ($_SERVER['REQUEST_METHOD'] !== 'POST') {
    answer(405, ['error' => 'Use POST']);
}
$root = getenv('COMMANDER_CLIP_DIR') ?: (defined('SINGLE_FILE') ? singleConfigDir() : '/var/lib/commander') . '/clip';

if ($action === 'offer') {
    $file = "$root/offer-" . field('OFFER', '/^[0-9a-f]{32}$/D');
    $taken = "$file.taken" . bin2hex(random_bytes(4));
    if (!@rename($file, $taken)) { // csak az első kérő kapja meg
        answer(404, ['error' => 'This code was already used or has expired']);
    }
    $fresh = time() - (int) filemtime($taken) < CLIP_KEEP;
    $data = (string) file_get_contents($taken);
    unlink($taken);
    if (!$fresh) {
        answer(404, ['error' => 'This code was already used or has expired']);
    }
    header('Content-Type: application/octet-stream');
    echo $data;
    exit;
}

$channel = "$root/channel-" . field('CHANNEL', '/^[0-9a-f]{32}$/D');
$key = field('KEY', '/^[0-9a-f]{64}$/D');
$device = field('DEVICE', '/^[0-9a-f]{16}$/D');
$stored = @file_get_contents("$channel/key");
if ($stored === false || !hash_equals($stored, hash('sha256', $key))) {
    answer(403, ['error' => 'Forbidden']);
}

/** Az utolsó tartalom sorszáma és feladója. @return array{0: int, 1: string} */
function latest(string $channel): array
{
    [$number, $from] = explode(' ', (string) @file_get_contents("$channel/last") . ' ');

    return [(int) $number, $from];
}

if ($action === 'put') {
    if ((int) ($_SERVER['CONTENT_LENGTH'] ?? 0) > CLIP_LIMIT) {
        answer(413, ['error' => 'Too large']);
    }
    $data = (string) file_get_contents('php://input');
    if ($data === '' || strlen($data) > CLIP_LIMIT) {
        answer(400, ['error' => 'Invalid content']);
    }
    $lock = fopen("$channel/lock", 'c');
    if (!$lock || !flock($lock, LOCK_EX)) {
        answer(500, ['error' => "Can't write"]);
    }
    $number = max(latest($channel)[0] + 1, (int) (microtime(true) * 1000));
    $new = "$channel/new";
    if (@file_put_contents("$channel/item-$number", $data) !== strlen($data)
        || !@file_put_contents($new, "$number $device") || !rename($new, "$channel/last")) {
        @unlink("$channel/item-$number");
        answer(500, ['error' => "Can't write"]);
    }
    foreach (glob("$channel/item-*") ?: [] as $old) {
        if ($old !== "$channel/item-$number") {
            @unlink($old);
        }
    }
    answer(200, ['number' => $number]);
}

if ($action === 'wait') {
    $after = (int) ($_GET['after'] ?? 0);
    if (function_exists('set_time_limit')) {
        @set_time_limit(CLIP_WAIT + 30);
    }
    $end = microtime(true) + CLIP_WAIT;
    do {
        [$number, $from] = latest($channel);
        $file = "$channel/item-$number";
        if (time() - intdiv($number, 1000) >= CLIP_KEEP) {
            @unlink($file); // a lejártat akkor is, ha már mindenki megkapta
        } elseif ($number > $after && $from !== $device) {
            if (($data = @file_get_contents($file)) !== false) {
                header('Content-Type: application/octet-stream');
                header('Content-Length: ' . strlen($data));
                header("X-Clip-Number: $number");
                header("X-Clip-Device: $from");
                echo $data;
                exit;
            }
        }
        usleep(250_000);
    } while (microtime(true) < $end);
    answer(204);
}

answer(400, ['error' => 'Unknown action']);
