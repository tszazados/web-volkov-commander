<?php
declare(strict_types=1);

/*
 * A Commander szerveroldala.
 *   action=list path                    egy mappa tartalma
 *   action=info path                    az Info panel adatai
 *   action=drives                       a csatolt meghajtók
 *   action=run  path command cols rows  parancs futtatása, soronként egy JSON-üzenettel válaszol
 *   action=stop pid force               a futó parancs leállítása
 *   action=scan path data target        a másolandó vagy törlendő tételek (data: nevek JSON-ban)
 *   action=scan … move=1                ugyanez áthelyezéshez
 *   action=copy data mode first         másolás (data: [{from, to}], first: csak az első tétel módja)
 *   action=move data mode first         átnevezés vagy áthelyezés; {from, remove: true}: a kiürült mappa törlése
 *   action=delete data                  végleges törlés (data: [{from}])
 *   action=trash data                   a lomtárba; ami oda nem mehet, annál notrash (trash.php)
 *   action=trashlist                    a lomtár tartalma
 *   action=trashrestore data mode first, action=trashpurge data   vissza a helyére, végleges törlés (data: [{from: id}])
 *   action=mkdir path name              mappakészítés
 *   action=read path offset length      egy fájl darabja
 *   action=find path offset text        keresés egy fájlban (text: base64)
 *   action=sizes data                   mappák teljes mérete
 *   action=findfiles path mask text options   fájlkeresés; a text base64, az options JSON (tools.php, FindOptions)
 *   action=findfiles … options {archives, bulk}   archívumokban is; csak a fájlok, csomagokban (archive.php)
 *   action=tree path mask options {exclude, depth}   a mappa teljes listája összehasonlításhoz (archive.php)
 *   action=digests path data   ellenőrző összegek; a data a mappához mért nevek (archive.php)
 *   action=checksums path data   a fájlok SHA-256 összege, amilyet más programok is számolnak (tools.php)
 *   action=duplicates path mask options   azonos tartalmú fájlok (archive.php)
 *   action=image path                   egy kép, a valódi típusával
 *   action=text path                    egy dokumentum (docx, xlsx, odt…) szövege (archive.php)
 *   action=media path                   POST: egy videó vagy hang címe; GET: a fájl egy darabja a lejátszónak
 *   action=load path                    egy egész fájl a szerkesztőnek
 *   action=save path time size force    mentés; a tartalom a kérés törzse
 *   action=attributes path data set clear time   jogok és idő
 *   action=memory, action=setup         memóriaadatok, a saját fájlok helye
 *   action=readonly on                  a szerver csak olvasható legyen-e
 *   action=stat path                    egy útvonal állapota (a helyi mappákkal való átvitelhez)
 *   action=download path offset         egy egész fájl nyersen, vagy a folytatása
 *   action=upload path token offset mode last time again   egy darab a feltöltésből; a tartalom a kérés törzse
 *   action=uploadabort path token       a megszakított feltöltés átmeneti fájlja
 *   action=mkdirs path                  mappa, ha még nincs
 *   action=remove path emptied          egy fájl vagy üres mappa törlése
 *   action=pack path staged             egy átmeneti mappa tartalma egy archívumba (archive.php)
 *   action=bulk data                    több fájl egy válaszban (data: útvonalak)
 *   action=unstage staged               az átmeneti mappa törlése
 *   action=clipcreate, clipoffer, clipremove   a telefonos vágólap csatornái (clip.php)
 *   action=share path hours             ideiglenes letöltési link egy fájlhoz (share.php)
 *   action=sharefolder path hours       ideiglenes letöltési link egy mappához (give.php)
 *   action=shareupload path hours limit   ideiglenes feltöltési link egy mappához, legfeljebb limit bájtnak (receive.php)
 *   action=sharelist, action=shareend id   az érvényes linkek; egy link megszüntetése
 *
 * Ha egy útvonal tömörített fájl belsejébe vezet, a kérést a helper/ mappa programja végzi el (archive.php).
 *
 * NINCS benne belépés és mappakorlát: mindent elér, amit a PHP-t futtató felhasználó. A belépést az egyfájlos változat
 * (tools/single-stub.php) maga kéri. Külön fájlokként a webszerver jelszava kell elé, és alapból csak olvasható.
 */

// A helyi beállítások: ALLOWED_HOSTS, a címek, amelyeken a Commander elérhető (minta: config.example.php).
// Az egyfájlos változat (tools/pack.php) ezt előbb maga megadja.
if (!defined('ALLOWED_HOSTS') && is_file(__DIR__ . '/config.php')) {
    require __DIR__ . '/config.php';
}
if (!defined('ALLOWED_HOSTS')) {
    http_response_code(500);
    exit('{"error":"Create config.php next to api.php (see config.example.php)"}');
}

// A jelzések számai; a PHP ezeket csak a pcntl bővítménnyel ismeri.
const HANGUP = 1;
const INTERRUPT = 2;
const KILL = 9;

/**
 * A futtatott parancs burka. A 3-as csatornán jelenti a folyamatcsoport számát, a végén pedig a mappát,
 * ahová a parancs elnavigált.
 */
const SHELL = <<<'BASH'
    echo $$ >&3
    stty cols "$2" rows "$3" <&1 2>/dev/null
    shopt -s expand_aliases
    alias ls='ls --color=auto' grep='grep --color=auto'
    cd..() { cd ..; }
    trap 'printf %s "$PWD" >&3' EXIT
    eval "$1"
    BASH;

final class ApiError extends RuntimeException {}

/** A webtárhelyek egy része letiltja; ott marad a beállított időkorlát. */
function noTimeLimit(): void
{
    if (function_exists('set_time_limit')) {
        @set_time_limit(0);
    }
}

function setting(string $name, string $value): void
{
    if (function_exists('ini_set')) {
        @ini_set($name, $value);
    }
}

/** Egy figyelmeztetés a válaszban elrontaná a JSON-t; ahol a tárhely nem engedi átállítani, ott mi nyeljük el. */
function hideWarnings(): void
{
    setting('display_errors', '0');
    if (!in_array(strtolower((string) ini_get('display_errors')), ['', '0', 'off', 'stderr'], true)) {
        set_error_handler(fn() => true);
    }
}

/** Van, ahol a PHP nem indíthat programot: ott nincs parancssor, archívum és dokumentum. */
function needPrograms(): void
{
    if (!function_exists('proc_open')) {
        throw new ApiError("This web hosting doesn't let PHP start programs (proc_open), so commands, archives and documents don't work here");
    }
}

/** @return array{total: float, free: float} */
function diskSpace(string $path): array
{
    return [
        'total' => (float) (function_exists('disk_total_space') ? @disk_total_space($path) : 0),
        'free' => (float) (function_exists('disk_free_space') ? @disk_free_space($path) : 0),
    ];
}

require __DIR__ . '/operations.php';
require __DIR__ . '/trash.php';
require __DIR__ . '/share.php';
require __DIR__ . '/give.php';
require __DIR__ . '/receive.php';
require __DIR__ . '/tools.php';
require __DIR__ . '/transfer.php';
require __DIR__ . '/archive.php';
require __DIR__ . '/clip.php';

/** @return list<array{name: string, dir: bool, size: int, time: int, mode: int, owner: string}> */
function listDirectory(string $path): array
{
    if (!is_dir($path)) {
        $allowed = ini_get('open_basedir');
        throw new ApiError(match (true) {
            file_exists($path) => 'Not a directory',
            $allowed && !array_filter(explode(PATH_SEPARATOR, $allowed), fn(string $folder) => str_starts_with("$path/", rtrim($folder, '/') . '/'))
                => "This web hosting lets PHP only into $allowed",
            default => 'Directory not found',
        });
    }
    $names = @scandir($path, SCANDIR_SORT_NONE);
    if ($names === false) {
        throw new ApiError('Access denied');
    }

    $items = [];
    foreach ($names as $name) {
        if ($name === '.' || ($name === '..' && $path === '/')) {
            continue;
        }
        $full = rtrim($path, '/') . '/' . $name;
        // Törött linknél a stat nem megy, ilyenkor magának a linknek az adatai kellenek.
        $stat = @stat($full) ?: @lstat($full);
        $dir = @is_dir($full);
        $items[] = [
            'name' => $name,
            'dir' => $dir,
            'size' => $dir || !$stat ? 0 : $stat['size'],
            'time' => $stat ? $stat['mtime'] : 0,
            'mode' => $stat ? $stat['mode'] & 07777 : 0,
            'owner' => $stat ? ownerOf($stat) : '',
        ];
    }

    return $items;
}

/** A fájl gazdája "felhasználó:csoport" alakban; akinek nincs neve, annak a száma. @param array<int|string, int> $stat */
function ownerOf(array $stat): string
{
    return accountName('passwd', $stat['uid']) . ':' . accountName('group', $stat['gid']);
}

/** A posix bővítmény nincs mindenhol telepítve; nélküle a rendszer listájából, ha azt olvashatjuk. */
function accountName(string $list, int $id): string
{
    static $names = [];
    if (!isset($names[$list])) {
        $names[$list] = [];
        foreach (function_exists('posix_getpwuid') ? [] : (@file("/etc/$list") ?: []) as $line) {
            $fields = explode(':', $line);
            $names[$list][(int) ($fields[2] ?? -1)] ??= $fields[0];
        }
    }
    if (!isset($names[$list][$id]) && function_exists('posix_getpwuid')) {
        $account = $list === 'group' ? posix_getgrgid($id) : posix_getpwuid($id);
        $names[$list][$id] = $account['name'] ?? $id;
    }

    return (string) ($names[$list][$id] ?? $id);
}

/** A csatolt fájlrendszerek. @return list<array{device: string, path: string, type: string}> */
function mounts(): array
{
    $mounts = [];
    foreach (@file('/proc/self/mounts') ?: [] as $line) {
        // A szóköz és társai \\040 alakban szerepelnek.
        [$device, $path, $type] = array_map(stripcslashes(...), explode(' ', $line));
        $mounts[] = compact('device', 'path', 'type');
    }

    return $mounts;
}

/** Amelyik fájlrendszeren az útvonal van. @return array{device: string, path: string, type: string} */
function mountOf(string $path): array
{
    static $mounts = null;
    $mount = ['device' => '', 'path' => '', 'type' => ''];
    foreach ($mounts ??= mounts() as $candidate) {
        $inside = str_starts_with("$path/", rtrim($candidate['path'], '/') . '/');
        if ($inside && strlen($candidate['path']) >= strlen($mount['path'])) {
            $mount = $candidate;
        }
    }

    return $mount;
}

/** A rendszer belső, fájlkezelésre nem való része-e. @param array{path: string, type: string} $mount */
function internalMount(array $mount): bool
{
    return preg_match('#^/(proc|sys|dev|run)(/|$)(?!media/)#', $mount['path']) || in_array($mount['type'], ['squashfs', 'overlay'], true);
}

/**
 * Amit a df is mutat, a rendszer belső, fájlkezelésre nem való részei és a nem olvasható helyek nélkül.
 * @return list<array{device: string, path: string, type: string, total: float, free: float}>
 */
function drives(): array
{
    $drives = [];
    foreach (mounts() as $mount) {
        $path = $mount['path'];
        if ((internalMount($mount) && $path !== '/') || !is_dir($path) || !is_readable($path)) {
            continue;
        }
        $space = diskSpace($path);
        if ($space['total']) {
            $drives[$path] = $mount + $space; // egymásra csatolva a későbbi él
        }
    }
    ksort($drives);

    // Ugyanaz a fájlrendszer több helyre is be lehet csatolva (pl. a szolgáltatás saját /tmp-je): egyszer elég.
    $unique = [];
    foreach ($drives as $path => $drive) {
        $unique[stat($path)['dev'] ?? $path] ??= $drive;
    }
    if (!$unique) { // a szolgáltató nem mutatja a lemezeket: legalább ide lehessen jönni
        $unique[] = ['device' => '', 'path' => __DIR__, 'type' => 'web'] + diskSpace(__DIR__);
    }

    return array_values($unique);
}

/** Az Info panel adatai. @return array<string, mixed> */
function systemInfo(string $path): array
{
    $mount = mountOf($path);
    preg_match_all('/^(MemTotal|MemAvailable):\s+(\d+)/m', (string) @file_get_contents('/proc/meminfo'), $m);
    $memory = array_combine($m[1], $m[2]);
    $note = rtrim($path, '/') . '/dirinfo';

    return [
        'device' => $mount['device'],
        'mount' => $mount['path'],
        ...diskSpace($path),
        'memory' => 1024 * (int) ($memory['MemTotal'] ?? 0),
        'memoryFree' => 1024 * (int) ($memory['MemAvailable'] ?? 0),
        'dirinfo' => is_file($note) ? (string) @file_get_contents($note, length: 4096) : null,
    ];
}

/** Innentől a válasz soronként egy JSON-üzenet, és a művelet a kapcsolat bontásáról is tudni fog. */
function startStream(): void
{
    noTimeLimit();
    ignore_user_abort(true);
    header('Content-Type: application/x-ndjson; charset=utf-8');
    header('X-Accel-Buffering: no'); // az nginx se gyűjtse össze
}

/** Egy üzenet a menet közben küldött válaszban. @param array<string, mixed> $message */
function send(array $message): void
{
    // Az Apache az utolsó, 4 KB-nál kisebb darabot visszatartja; így abban mindig csak a kitöltés van.
    echo json_encode((object) $message, JSON_THROW_ON_ERROR | JSON_INVALID_UTF8_SUBSTITUTE), "\n", str_repeat(' ', 4096);
    flush();
}

/**
 * Lefuttat egy parancsot, és menet közben küldi a kimenetét:
 * {"pid":…}, {"out":"base64"}…, végül {"cwd":"…"}. Az üres {} csak életjel.
 */
function runCommand(string $path, string $command, int $cols, int $rows): void
{
    if (!is_dir($path)) {
        throw new ApiError(insideArchive($path, true) ? "Commands can't run inside an archive" : 'Directory not found');
    }
    needPrograms();
    $user = currentUser();
    $env = [
        'HOME' => $user['dir'], 'USER' => $user['name'], 'LOGNAME' => $user['name'], 'SHELL' => '/bin/bash',
        'PATH' => '/usr/local/bin:/usr/bin:/usr/local/sbin:/usr/sbin', 'LANG' => 'C.UTF-8',
        'TERM' => 'linux', 'PWD' => $path, 'PAGER' => 'cat', 'GIT_PAGER' => 'cat', 'SYSTEMD_PAGER' => 'cat',
    ];
    $start = ['setsid', '-w', 'bash', '-lc', SHELL, 'commander', $command, (string) $cols, (string) $rows];
    // A kimenet terminál, hogy az ls oszlopos és színes legyen; a bemenet üres, hogy a sudo se várjon jelszóra.
    // Némelyik tárhelyen nincs terminál: ott egyszerű cső.
    $process = @proc_open($start, [['file', '/dev/null', 'r'], ['pty'], ['pty'], ['pipe', 'w']], $pipes, $path, $env)
        ?: @proc_open($start, [['file', '/dev/null', 'r'], ['pipe', 'w'], ['redirect', 1], ['pipe', 'w']], $pipes, $path, $env);
    if (!$process) {
        throw new ApiError("Can't start the shell");
    }

    startStream();
    stream_set_blocking($pipes[1], false);
    stream_set_blocking($pipes[3], false);
    $report = ''; // "pid\nmappa"
    $group = 0;
    $deadline = null;

    while (true) {
        // Még olvasás előtt nézzük meg, hogy él-e, így a végén kiírt sorok sem vesznek el.
        $running = proc_get_status($process)['running'];
        $deadline ??= $running ? null : microtime(true) + 1; // háttérben maradt folyamat ne tartsa fel
        $ending = !str_ends_with($report, "\n") && $report !== '';
        $read = [$pipes[1], $pipes[3]];
        $none = null;
        @stream_select($read, $none, $none, $running && !$ending ? 1 : 0, $running ? 20000 : 0);
        $output = (string) @fread($pipes[1], 65536);
        $report .= (string) @fread($pipes[3], 8192);

        if (!$group && str_contains($report, "\n")) {
            $group = (int) $report;
            send(['pid' => $group]);
        }
        send($output === '' ? [] : ['out' => base64_encode($output)]);
        if (connection_aborted()) { // bezárták vagy újratöltötték az oldalt
            if ($group) {
                signalGroup($group, HANGUP);
            }
            return;
        }
        if (!$running && ($output === '' || microtime(true) > $deadline)) {
            break;
        }
    }
    send(['cwd' => explode("\n", $report, 2)[1] ?? '']);
}

/** Jelzés egy egész folyamatcsoportnak. A posix bővítmény nincs mindenhol telepítve, ezért a kill paranccsal. */
function signalGroup(int $group, int $signal): bool
{
    $null = ['file', '/dev/null', 'w'];
    $process = proc_open(['/usr/bin/kill', "-$signal", '--', "-$group"], [1 => $null, 2 => $null], $pipes);

    return $process && proc_close($process) === 0;
}

/** Ctrl+C, másodszorra erővel. @return array<string, mixed> */
function stopCommand(int $group, bool $force): array
{
    return ['stopped' => $group > 1 && signalGroup($group, $force ? KILL : INTERRUPT)];
}

/**
 * Idegen weboldal a böngészőn át se adhasson parancsot: saját fejlécet más oldal nem küldhet,
 * a Host ellenőrzése pedig azt zárja ki, hogy egy idegen domain mutasson erre a gépre.
 */
function checkOrigin(): void
{
    $host = preg_replace('/:\d+$/', '', strtolower($_SERVER['HTTP_HOST'] ?? ''));
    // A lejátszó maga kéri a fájlt, és nem tud fejlécet küldeni; hogy a mi oldalunkról, azt a böngésző igazolja.
    $player = $_SERVER['REQUEST_METHOD'] === 'GET' && ($_GET['action'] ?? '') === 'media' && ($_SERVER['HTTP_SEC_FETCH_SITE'] ?? '') === 'same-origin';
    if (!in_array($host, ALLOWED_HOSTS, true) || (($_SERVER['HTTP_X_COMMANDER'] ?? '') !== '1' && !$player)) {
        http_response_code(403);
        exit('{"error":"Forbidden"}');
    }
}

function param(string $name): string
{
    $value = $_POST[$name] ?? $_GET[$name] ?? '';
    if (!is_string($value) || str_contains($value, "\0")) {
        throw new ApiError("Invalid parameter: $name");
    }

    return $value;
}

/** A data paraméter JSON-listája. @return list<mixed> */
function listParam(): array
{
    $list = json_decode(param('data'), true);
    if (!is_array($list) || !array_is_list($list) || str_contains(param('data'), '\u0000')) {
        throw new ApiError('Invalid parameter: data');
    }

    return $list;
}

hideWarnings();
header('Content-Type: application/json; charset=utf-8');
header('Cache-Control: no-store');
checkOrigin();

try {
    $mode = param('mode') ?: 'ask';
    $modeOf = fn(int $index) => $index === 0 && param('first') ? param('first') : $mode;
    checkReadOnly(param('action'));
    $archive = archiveRequest(param('action'));
    $result = match ($archive ? 'archive' : param('action')) {
        'archive' => runArchiveRequest($archive),
        'run' => runCommand(param('path'), param('command'), (int) param('cols'), (int) param('rows')),
        'copy' => processItems(listParam(), fn(array $item, int $index, Closure $report) =>
            copyItem($item['from'], $item['to'], $modeOf($index), $report)),
        'move' => processItems(listParam(), fn(array $item, int $index, Closure $report) => ($item['remove'] ?? false)
            ? removeEmptied($item['from'])
            : moveItem($item['from'], $item['to'], $modeOf($index), $report)),
        'delete' => processItems(listParam(), fn(array $item) => deleteItem($item['from'])),
        'trash' => processItems(listParam(), fn(array $item) => trashItem($item['from'])),
        'trashlist' => trashList(),
        'trashrestore' => processItems(listParam(), fn(array $item, int $index) => restoreItem($item['from'], $modeOf($index))),
        'trashpurge' => processItems(listParam(), fn(array $item, int $index, Closure $report) => purgeItem($item['from'], $report)),
        'read' => readPart(param('path'), (int) param('offset'), (int) param('length')),
        'scan' => ['items' => scanItems(param('path'), listParam(), param('target'), param('move') === '1')],
        'mkdir' => makeDirectory(param('path'), param('name')),
        'find' => findInFile(param('path'), (int) param('offset'), (string) base64_decode(param('text'))),
        'list' => ['items' => listDirectory(param('path'))],
        'info' => systemInfo(param('path')),
        'drives' => ['drives' => drives()],
        'sizes' => directorySizes(listParam()),
        'checksums' => checksums(param('path'), listParam()),
        'findfiles' => findFiles(param('path'), new FindOptions(param('mask'), (string) base64_decode(param('text')), param('options'))),
        'image' => sendImage(param('path')),
        'media' => $_SERVER['REQUEST_METHOD'] === 'GET' ? sendMedia(param('path')) : mediaAddress(param('path')),
        'load' => loadFile(param('path')),
        'save' => saveFile(param('path'), requestBody(), param('time'), param('size'), param('force') === '1'),
        'attributes' => setAttributes(param('path'), listParam(), (int) param('set'), (int) param('clear'), param('time')),
        'memory' => memoryInfo(),
        'setup' => setup(),
        'readonly' => setReadOnly(param('on') === '1'),
        'stat' => statPath(param('path')),
        'download' => downloadFile(param('path'), (int) param('offset')),
        'upload' => uploadPart(param('path'), param('token'), (int) param('offset'), param('mode'), param('last') === '1',
            param('time'), param('again') === '1', requestBody()),
        'uploadabort' => abortUpload(param('path'), param('token')),
        'mkdirs' => ensureDirectory(param('path')),
        'remove' => removePath(param('path'), param('emptied') === '1'),
        'clipcreate' => clipCreate(),
        'clipoffer' => clipOffer(),
        'clipremove' => clipRemove(),
        'share' => shareCreate(param('path'), (int) param('hours')),
        'sharefolder' => shareFolder(param('path'), (int) param('hours')),
        'shareupload' => shareUpload(param('path'), (int) param('hours'), (int) param('limit')),
        'sharelist' => shareList(),
        'shareend' => shareRemove(param('id')),
        'stop' => stopCommand((int) param('pid'), param('force') === '1'),
        default => throw new ApiError('Unknown action'),
    };
} catch (ApiError $e) {
    http_response_code(400);
    $result = ['error' => $e->getMessage()];
} catch (Error $e) {
    if (!preg_match('/^Call to undefined function (\w+)/', $e->getMessage(), $m)) {
        throw $e;
    }
    http_response_code(400);
    $result = ['error' => "This web hosting has turned off the PHP function $m[1]"];
}

if ($result !== null) { // a null már elküldte a saját válaszát
    echo json_encode($result, JSON_THROW_ON_ERROR | JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES | JSON_INVALID_UTF8_SUBSTITUTE);
}
