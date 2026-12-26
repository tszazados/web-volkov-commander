//go:build linux || js

package main

// A freedesktop.org szabványa: files/név a tartalom, info/név.trashinfo a régi hely. Egy fájl csak a saját fájlrendszerén lévő
// lomtárba kerülhet, mert odavinni átnevezés, nem másolás: a saját mappa lomtárába, vagy a kötet gyökerében lévő .Trash-uid mappába.

import (
	"errors"
	"net/url"
	"os"
	"path/filepath"
	"slices"
	"strconv"
	"strings"
	"time"
)

const (
	trashInfo = ".trashinfo"
	trashName = 200 // ennyi bájt marad a névből, hogy a .trashinfo és a sorszám is elférjen
)

// trashPlace: a base a gyökér, amelyhez képest a fájlok régi helye fel van írva; a saját lomtárban üres.
type trashPlace struct{ path, base string }

func homeTrash() string {
	data := os.Getenv("XDG_DATA_HOME")
	if !filepath.IsAbs(data) {
		home, err := os.UserHomeDir()
		if err != nil {
			return ""
		}
		data = filepath.Join(home, ".local", "share")
	}
	return filepath.Join(data, "Trash")
}

func trashPlaces(mounts []string) []trashPlace {
	places := []trashPlace{}
	if home := homeTrash(); home != "" {
		places = append(places, trashPlace{home, ""})
	}
	for _, mount := range mounts {
		places = append(places, trashPlace{filepath.Join(mount, ".Trash-"+strconv.Itoa(os.Getuid())), mount})
	}
	return places
}

// makeTrash: kész-e a lomtár mappája, és csak a miénk-e; ha hiányzik, elkészíti.
func makeTrash(folder string) bool {
	for _, path := range []string{folder, filepath.Join(folder, "files"), filepath.Join(folder, "info")} {
		_ = os.MkdirAll(path, 0o700)
		info, err := os.Lstat(path)
		if err != nil || !info.IsDir() || !ownedByUs(info) || info.Mode().Perm()&0o022 != 0 {
			return false
		}
	}
	return true
}

func moveToTrash(path string) error {
	mount := []string{}
	if own := mountOf(path).Path; slices.Contains(trashMounts(), own) { // máshol a lomtár ablaka nem keresné
		mount = append(mount, own)
	}
	for _, place := range trashPlaces(mount) {
		folder := canonical(localFiles{}, place.path)
		if !sameFilesystem(localFiles{}, path, folder) {
			continue
		}
		if insideFolder(path, folder) {
			return noTrash{"It is already in the trash"}
		}
		if insideFolder(folder, path) {
			return noTrash{"The trash itself is in this directory"}
		}
		if makeTrash(folder) {
			return putInTrash(path, folder, place.base)
		}
	}
	return noTrash{"There is no trash on this drive"}
}

func putInTrash(path, folder, base string) error {
	old := path
	if base != "" {
		if relative, err := filepath.Rel(base, path); err == nil {
			old = relative
		}
	}
	content := "[Trash Info]\nPath=" + (&url.URL{Path: old}).EscapedPath() + "\nDeletionDate=" + time.Now().Format("2006-01-02T15:04:05") + "\n"
	name := shortName(filepath.Base(path), trashName)
	for n := 1; n < 100000; n++ {
		free := name
		if n > 1 {
			free += "." + strconv.Itoa(n)
		}
		target, info := filepath.Join(folder, "files", free), filepath.Join(folder, "info", free+trashInfo)
		if _, err := os.Lstat(target); err == nil {
			continue
		}
		file, err := os.OpenFile(info, os.O_CREATE|os.O_EXCL|os.O_WRONLY, 0o600)
		if errors.Is(err, os.ErrExist) {
			continue
		} else if err != nil {
			return err
		}
		_, err = file.WriteString(content)
		if closing := file.Close(); err == nil {
			err = closing
		}
		if err == nil {
			err = os.Rename(path, target)
		}
		if err != nil {
			_ = os.Remove(info)
		}
		return err
	}
	return fail("The trash has too many files with this name")
}

func listTrash() []trashed {
	seen := []os.FileInfo{} // ugyanaz a lemez több helyre is be lehet csatolva
	result := []trashed{}
folders:
	for _, place := range trashPlaces(trashMounts()) {
		folder := canonical(localFiles{}, place.path)
		stat, err := os.Stat(filepath.Join(folder, "info"))
		if err != nil || !ownedByUs(stat) {
			continue
		}
		for _, other := range seen {
			if os.SameFile(stat, other) {
				continue folders
			}
		}
		seen = append(seen, stat)
		entries, _ := os.ReadDir(filepath.Join(folder, "info"))
		for _, entry := range entries {
			name, isInfo := strings.CutSuffix(entry.Name(), trashInfo)
			item := trashed{file: filepath.Join(folder, "files", name), info: filepath.Join(folder, "info", entry.Name())}
			info, err := entry.Info()
			stat, statError := os.Lstat(item.file)
			if !isInfo || name == "" || err != nil || statError != nil || !info.Mode().IsRegular() {
				continue
			}
			if item.path = trashOrigin(item.info, place.base); item.path == "" {
				continue
			}
			item.time, item.dir = info.ModTime(), stat.IsDir()
			if !item.dir {
				item.size = stat.Size()
			}
			result = append(result, item)
		}
	}
	return result
}

// trashOrigin: ahol a fájl a törlése előtt volt; "", ha a leíró hibás.
func trashOrigin(info, base string) string {
	content, err := os.ReadFile(info)
	if err != nil {
		return ""
	}
	for _, line := range strings.Split(string(content), "\n") {
		value, found := strings.CutPrefix(line, "Path=")
		if !found {
			continue
		}
		path, err := url.PathUnescape(strings.TrimSpace(value))
		if err != nil || path == "" || strings.ContainsRune(path, 0) || (!filepath.IsAbs(path) && base == "") {
			return ""
		}
		if !filepath.IsAbs(path) {
			path = filepath.Join(base, path)
		}
		return filepath.Clean(path)
	}
	return ""
}
