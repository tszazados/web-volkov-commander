<?php
// Goes into both programs made by tools/pack.php. The programs for Linux are there for the server anyway; the package
// that is downloaded for a computer with Linux has the same ones, so it isn't stored, only put together from them.

const LINUX_PACKAGE = 'helper/web-volkov-commander-helper-linux.tar.gz';
const LINUX_PACKAGE_FILES = [
    'web-volkov-commander-helper-linux-amd64' => 'helper/server-linux-amd64',
    'web-volkov-commander-helper-linux-arm64' => 'helper/server-linux-arm64',
    'start.sh' => 'helper/start.sh',
    'licenses.txt' => 'helper/licenses.txt',
];

/** What stands before a file in a tar. */
function tarHeader(string $name, int $size, int $time): string
{
    $header = fn(string $sum): string => pack('a100a8a8a8a12a12a8a1a100a6a2a32a32a183', $name, str_ends_with($name, '.txt') ? '0000644' : '0000755',
        '0000000', '0000000', sprintf('%011o', $size), sprintf('%011o', $time), $sum, '0', '', "ustar\0", '00', 'root', 'root', '');

    return $header(sprintf("%06o\0 ", array_sum(unpack('C*', $header('        ')))));
}

/** What stands after a file: tar goes in blocks of 512. */
function tarGap(int $size): string
{
    return str_repeat("\0", -$size & 511);
}
