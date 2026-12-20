package main

// macOS: a gyökér és a /Volumes alatti lemezek. (Nincs kipróbálva; a fordítás a teljesség kedvéért.)

import (
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"syscall"
)

type mount struct{ Device, Path, Type string }

func mountOf(path string) mount {
	var stat syscall.Statfs_t
	if syscall.Statfs(path, &stat) != nil {
		return mount{}
	}
	return mount{Device: byteString(stat.Mntfromname[:]), Path: byteString(stat.Mntonname[:]), Type: byteString(stat.Fstypename[:])}
}

func byteString(raw []int8) string {
	out := make([]byte, 0, len(raw))
	for _, char := range raw {
		if char == 0 {
			break
		}
		out = append(out, byte(char))
	}
	return string(out)
}

func pseudoFilesystem(path string) bool {
	kind := mountOf(path).Type
	return kind == "devfs" || kind == "autofs"
}

func diskSpace(path string) (uint64, uint64) {
	var stat syscall.Statfs_t
	if path == "" || syscall.Statfs(path, &stat) != nil {
		return 0, 0
	}
	return stat.Blocks * uint64(stat.Bsize), stat.Bavail * uint64(stat.Bsize)
}

func drives() []drive {
	paths := []string{"/"}
	if entries, err := os.ReadDir("/Volumes"); err == nil {
		for _, entry := range entries {
			paths = append(paths, filepath.Join("/Volumes", entry.Name()))
		}
	}
	result := []drive{}
	seen := map[string]bool{}
	for _, path := range paths {
		m := mountOf(path)
		if seen[m.Device] {
			continue
		}
		seen[m.Device] = true
		total, free := diskSpace(path)
		result = append(result, drive{Device: m.Device, Path: toClient(path), Type: m.Type, Total: total, Free: free})
	}
	return result
}

func memoryInfo() (uint64, uint64) { return 0, 0 }

func sameDevice(from, toDir string) bool {
	var a, b syscall.Stat_t
	return syscall.Lstat(from, &a) == nil && syscall.Stat(toDir, &b) == nil && a.Dev == b.Dev
}

func hardLinkKey(info os.FileInfo) (string, bool) {
	stat, ok := info.Sys().(*syscall.Stat_t)
	if !ok || stat.Nlink < 2 {
		return "", false
	}
	return strconv.FormatInt(int64(stat.Dev), 10) + ":" + strconv.FormatUint(stat.Ino, 10), true
}

func keepOwner(path string, info os.FileInfo) {
	if info == nil {
		return
	}
	if stat, ok := info.Sys().(*syscall.Stat_t); ok {
		_ = os.Lchown(path, int(stat.Uid), int(stat.Gid))
	}
}

func samePath(a, b string) bool { return filepath.Clean(a) == filepath.Clean(b) }

func hasPathPrefix(path, folder string) bool {
	return strings.HasPrefix(filepath.Clean(path)+"/", strings.TrimRight(filepath.Clean(folder), "/")+"/") && !samePath(path, folder)
}
