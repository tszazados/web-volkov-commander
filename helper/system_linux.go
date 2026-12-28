package main

// Linux: a csatolt fájlrendszerek a /proc/self/mounts-ból, mint a szerveren.

import (
	"os"
	"path/filepath"
	"regexp"
	"sort"
	"strconv"
	"strings"
	"syscall"
)

type mount struct{ Device, Path, Type string }

// A rendszer belső részei, és amibe a keresés nem megy bele: nem valódi fájlok, némelyik olvasása örökre várna.
var pseudoTypes = map[string]bool{"proc": true, "sysfs": true, "devtmpfs": true, "devpts": true, "cgroup": true, "cgroup2": true,
	"securityfs": true, "debugfs": true, "tracefs": true, "pstore": true, "bpf": true, "mqueue": true, "hugetlbfs": true,
	"configfs": true, "fusectl": true, "autofs": true, "binfmt_misc": true, "efivarfs": true}

var internalPath = regexp.MustCompile(`^/(proc|sys|dev|run)(/|$)`)

func unescapeMount(text string) string {
	return regexp.MustCompile(`\\([0-7]{3})`).ReplaceAllStringFunc(text, func(code string) string {
		value, _ := strconv.ParseUint(code[1:], 8, 8)
		return string(rune(value))
	})
}

func mounts() []mount {
	data, _ := os.ReadFile("/proc/self/mounts")
	result := []mount{}
	for _, line := range strings.Split(string(data), "\n") {
		fields := strings.Fields(line)
		if len(fields) >= 3 {
			result = append(result, mount{unescapeMount(fields[0]), unescapeMount(fields[1]), fields[2]})
		}
	}
	return result
}

func mountOf(path string) mount {
	found := mount{}
	for _, candidate := range mounts() {
		inside := strings.HasPrefix(path+"/", strings.TrimRight(candidate.Path, "/")+"/")
		if inside && len(candidate.Path) >= len(found.Path) {
			found = candidate
		}
	}
	return found
}

// internalMount: a rendszer belső, fájlkezelésre nem való része-e.
func internalMount(m mount) bool {
	return (internalPath.MatchString(m.Path) && !strings.HasPrefix(m.Path, "/run/media/")) || m.Type == "squashfs" || m.Type == "overlay" || pseudoTypes[m.Type]
}

// trashMounts: amelyik fájlrendszer gyökerében lehet lomtár.
func trashMounts() []string {
	result := []string{}
	for _, m := range mounts() {
		if !internalMount(m) || m.Path == "/" {
			result = append(result, m.Path)
		}
	}
	return result
}

func pseudoFilesystem(path string) bool {
	return pseudoTypes[mountOf(path).Type]
}

func diskSpace(path string) (uint64, uint64) {
	var stat syscall.Statfs_t
	if path == "" || syscall.Statfs(path, &stat) != nil {
		return 0, 0
	}
	return stat.Blocks * uint64(stat.Bsize), stat.Bavail * uint64(stat.Bsize)
}

// drives: amit a df is mutat, a rendszer belső részei és a nem olvasható helyek nélkül; egy fájlrendszer egyszer.
func drives() []drive {
	byPath := map[string]drive{}
	for _, m := range mounts() {
		if (internalMount(m) && m.Path != "/") || !isDirectory(localFiles{}, m.Path) {
			continue
		}
		if _, err := os.ReadDir(m.Path); err != nil {
			continue
		}
		total, free := diskSpace(m.Path)
		if total > 0 {
			byPath[m.Path] = drive{Device: m.Device, Path: toClient(m.Path), Type: m.Type, Total: total, Free: free}
		}
	}
	paths := make([]string, 0, len(byPath))
	for path := range byPath {
		paths = append(paths, path)
	}
	sort.Strings(paths)
	seen := map[uint64]bool{}
	result := []drive{}
	for _, path := range paths {
		var stat syscall.Stat_t
		if syscall.Stat(path, &stat) == nil {
			if seen[stat.Dev] {
				continue
			}
			seen[stat.Dev] = true
		}
		result = append(result, byPath[path])
	}
	return result
}

// memoryValues: a /proc/meminfo, bájtban.
func memoryValues() map[string]uint64 {
	data, _ := os.ReadFile("/proc/meminfo")
	values := map[string]uint64{}
	for _, line := range strings.Split(string(data), "\n") {
		name, rest, found := strings.Cut(line, ":")
		if found {
			number, _ := strconv.ParseUint(strings.TrimSuffix(strings.TrimSpace(rest), " kB"), 10, 64)
			values[name] = number * 1024
		}
	}
	return values
}

func memoryInfo() (uint64, uint64) {
	values := memoryValues()
	return values["MemTotal"], values["MemAvailable"]
}

func sameDevice(from, toDir string) bool {
	var a, b syscall.Stat_t
	if syscall.Lstat(from, &a) != nil || syscall.Stat(toDir, &b) != nil {
		return false
	}
	return a.Dev == b.Dev && mountOf(from).Path == mountOf(toDir).Path
}

func hardLinkKey(info os.FileInfo) (string, bool) {
	stat, ok := info.Sys().(*syscall.Stat_t)
	if !ok || stat.Nlink < 2 {
		return "", false
	}
	return strconv.FormatUint(stat.Dev, 10) + ":" + strconv.FormatUint(stat.Ino, 10), true
}

// keepOwner: mentéskor a fájl tulajdonosa ne változzon (ha jogunk van hozzá).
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
