<?php
declare(strict_types=1);

/*
 * Egyetlen telepítő PHP-fájl készítése: php tools/pack.php [kimenet]
 *
 * A kimenet (alapból dist/commander-install.php) eleje egy kis PHP-program, a __halt_compiler(); után
 * pedig tömörítve az egész commander/ mappa, és ha van, a helper/dist/ is (a segédprogram lefordított
 * változatai, ezek a telepített Commander helper/ mappájába kerülnek), és az Android-app a clip/ mappába. A PHP a __halt_compiler() után
 * semmit sem értelmez, a program a __COMPILER_HALT_OFFSET__ helytől olvassa ki a csomagot önmagából.
 */

$root = dirname(__DIR__);
$output = $argv[1] ?? "$root/dist/commander-install.php";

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

$stub = rtrim((string) file_get_contents(__DIR__ . '/install-stub.php')); // a csomag rögtön a pontosvessző után kezdődik
$stub = str_replace('@VERSION@', $version, $stub);
@mkdir(dirname($output), 0777, true);
file_put_contents($output, $stub . $payload);
printf("%s: %d files, %s bytes, version %s\n", $output, count($files), number_format(filesize($output)), $version);
