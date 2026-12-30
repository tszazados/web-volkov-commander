<?php
declare(strict_types=1);

/*
 * Két fájlt készít: php tools/pack.php [mappa, alapból dist]
 *
 *   commander.php          az egész Commander egy fájlban, magából futtatva, saját belépéssel (single-stub.php)
 *   commander-install.php  telepítő: a commander/ mappát külön fájlokban rakja ki (install-stub.php)
 *
 * Mindkettő eleje PHP-program, a __halt_compiler(); után pedig tömörítve a commander/ mappa, és ha van, a
 * helper/dist/ (a segédprogram lefordított változatai, a Commander helper/ mappájába) és az Android-app (a clip/ mappába).
 * A PHP a __halt_compiler() után semmit sem értelmez, a program a __COMPILER_HALT_OFFSET__ helytől olvassa ki a csomagot önmagából.
 */

ini_set('memory_limit', '1G');
$root = dirname(__DIR__);
$target = rtrim($argv[1] ?? "$root/dist", '/');

/** @return array<string, string> a csomagbeli útvonal => a fájl helye */
function collect(string $dir, string $prefix): array
{
    $found = [];
    if (!is_dir($dir)) {
        return $found;
    }
    $iterator = new RecursiveIteratorIterator(new RecursiveDirectoryIterator($dir, FilesystemIterator::SKIP_DOTS));
    foreach ($iterator as $file) {
        /** @var SplFileInfo $file */
        $relative = substr($file->getPathname(), strlen($dir) + 1);
        if ($file->isFile() && $relative !== 'config.php') {
            $found[$prefix . str_replace('\\', '/', $relative)] = $file->getPathname();
        }
    }
    ksort($found);

    return $found;
}

$files = collect("$root/commander", '') + collect("$root/helper/dist", 'helper/');
$files['LICENSE'] = "$root/LICENSE";
if (is_file("$root/android/dist/web-commander.apk")) {
    $files['clip/web-commander.apk'] = "$root/android/dist/web-commander.apk";
}
require __DIR__ . '/linux-package.php';
unset($files[LINUX_PACKAGE]); // a részei úgyis itt vannak: a letöltésekor, illetve a telepítéskor áll össze belőlük
if (!isset($files['api.php'])) {
    fwrite(STDERR, "commander/api.php not found\n");
    exit(1);
}

$index = [];
$data = '';
foreach ($files as $path => $source) {
    $content = (string) file_get_contents($source);
    $index[] = ['path' => $path, 'size' => strlen($content), 'exec' => is_executable($source)];
    $data .= $content;
}
$version = trim((string) @shell_exec('git -C ' . escapeshellarg($root) . ' describe --tags --always --dirty 2>/dev/null')) ?: date('Y-m-d');
$payload = gzdeflate(json_encode(['version' => $version, 'files' => $index], JSON_UNESCAPED_SLASHES) . "\n" . $data, 9);

$pack = function (string $name, string $stub, string $payload) use ($target, $version): void {
    $output = "$target/$name";
    @mkdir($target, 0777, true);
    file_put_contents($output, str_replace('@VERSION@', $version, rtrim($stub)) . $payload); // a csomag rögtön a pontosvessző után kezdődik
    printf("%s: %s bytes, version %s\n", $output, number_format(filesize($output)), $version);
};
$linuxPackage = trim(substr((string) file_get_contents(__DIR__ . '/linux-package.php'), 5));
$stubOf = fn(string $name): string => str_replace('/*@LINUX_PACKAGE@*/', $linuxPackage, (string) file_get_contents(__DIR__ . "/$name"));
$pack('commander-install.php', $stubOf('install-stub.php'), $payload);

// ------------------------------------------------------------------ Az egyfájlos változat

/**
 * Egy PHP-fájl részei: a függvények, osztályok és állandók, és külön a futó utasítások. A require-ek kimaradnak,
 * mert a többi fájl is ide kerül.
 * @return array{0: string, 1: string, 2: list<string>} a harmadik a függvények nevei
 */
function splitProgram(string $file): array
{
    $declared = $running = $statement = '';
    $names = [];
    $first = null;
    $depth = 0;
    $tokens = PhpToken::tokenize((string) file_get_contents($file));
    foreach ($tokens as $i => $token) {
        if ($token->is(T_OPEN_TAG)) {
            continue;
        }
        $statement .= $token->text;
        if ($first === null) {
            if ($token->isIgnorable()) {
                continue;
            }
            $first = $token;
        }
        if ($token->is(T_ENCAPSED_AND_WHITESPACE)) {
            continue; // egy szöveg része: a benne lévő zárójel nem számít
        }
        if ($token->is(['{', T_CURLY_OPEN, T_DOLLAR_OPEN_CURLY_BRACES, '(', '['])) {
            $depth++;
        } elseif ($token->is(['}', ')', ']'])) {
            $depth--;
        }
        if ($depth > 0 || !($token->text === ';' || $token->text === '}')) {
            continue;
        }
        // az if … else és a try … catch egy utasítás
        for ($next = $i + 1; isset($tokens[$next]) && $tokens[$next]->isIgnorable(); $next++);
        if (isset($tokens[$next]) && $tokens[$next]->is([T_ELSE, T_ELSEIF, T_CATCH, T_FINALLY])) {
            continue;
        }
        if ($token->text === '}' && !$first->is([T_FUNCTION, T_FINAL, T_CLASS, T_ABSTRACT, T_IF, T_TRY, T_FOREACH, T_FOR, T_WHILE])) {
            continue; // match, névtelen függvény: a pontosvesszőig tart
        }
        if ($first->is([T_FUNCTION, T_FINAL, T_CLASS, T_ABSTRACT, T_CONST])) {
            $declared .= $statement;
            if ($first->is(T_FUNCTION) && preg_match('/function\s+(\w+)/', $statement, $m)) {
                $names[] = strtolower($m[1]);
            }
        } elseif (!$first->is([T_DECLARE, T_REQUIRE])) {
            $running .= $statement;
        }
        $statement = '';
        $first = null;
    }

    return [$declared, $running, $names];
}

$stub = $stubOf('single-stub.php');
preg_match_all('/^function (\w+)/m', $stub, $m);
$names = array_map(strtolower(...), $m[1]);
$code = '';
foreach (['api.php' => 'api', 'operations.php' => '', 'trash.php' => '', 'share.php' => '', 'give.php' => '', 'receive.php' => '', 'tools.php' => '', 'transfer.php' => '', 'archive.php' => '', 'clip.php' => '', 'clip/box.php' => 'clipBox'] as $file => $main) {
    [$declared, $running, $functions] = splitProgram("$root/commander/$file");
    if ($main === '' && trim(preg_replace('#//.*|/\*.*?\*/#s', '', $running)) !== '') {
        fwrite(STDERR, "$file: statements outside the functions\n");
        exit(1);
    }
    $names = [...$names, ...$functions];
    $code .= "// ---------------- $file\n" . trim($declared, "\n") . "\n\n" . ($main === '' ? '' : "function $main(): void\n{\n" . trim($running, "\n") . "\n}\n\n");
    unset($files[$file]);
}
if ($double = array_diff_assoc($names, array_unique($names))) {
    fwrite(STDERR, 'The same function in two files: ' . implode(', ', $double) . "\n");
    exit(1);
}
unset($files['.user.ini'], $files['config.example.php']);
$index = [];
$data = '';
foreach ($files as $path => $source) {
    $content = (string) file_get_contents($source);
    if ($path === 'style.css') {
        $content = str_replace('url("fonts/', 'url("?f=fonts/', $content); // commander.php?f=style.css mellől
    }
    $packed = (string) gzencode($content, 9);
    $index[$path] = [strlen($data), strlen($packed), strlen($content), hash('sha256', $content)];
    $data .= $packed;
}
$index = json_encode($index, JSON_UNESCAPED_SLASHES | JSON_THROW_ON_ERROR);
$pack('commander.php', str_replace('/*@CODE@*/', trim($code), $stub), strlen($index) . "\n$index$data");
