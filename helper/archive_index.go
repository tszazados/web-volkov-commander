package main

// A tar és a rar listájához az egészet végig kell olvasni. Hogy ez ne minden mappaváltáskor történjen meg,
// a listát megjegyezzük: a segédprogram a memóriában, a szerveren (ahol minden kérés külön folyamat) fájlban.

import (
	"crypto/sha256"
	"encoding/gob"
	"encoding/hex"
	"fmt"
	"os"
	"path/filepath"
	"sort"
	"sync"
	"time"
)

const (
	indexWorth = 200 * time.Millisecond // ennél gyorsabban meglevő listát nem érdemes megjegyezni
	indexCount = 16
)

var remembered struct {
	lock  sync.Mutex
	lists map[string][]archiveEntry
	order []string
}

// indexed: az archívum tételei; ha a fájl nem változott azóta, a megjegyzett lista.
func indexed(a *archiveFiles, info os.FileInfo) ([]archiveEntry, error) {
	if _, nested := a.host.(*archiveFiles); nested {
		return a.reader.entries()
	}
	switch a.kind.container {
	case "tar", "rar", "single":
	default:
		return a.reader.entries()
	}
	if a.password() != "" { // a titkos nevek listája ne maradjon meg sehol
		return a.reader.entries()
	}
	key := fmt.Sprintf("1\n%s\n%s\n%d\n%d\n%v", version, a.label, info.Size(), info.ModTime().UnixNano(), a.kind)
	if list, found := recall(key); found {
		return list, nil
	}
	start := time.Now()
	list, err := a.reader.entries()
	if err == nil && time.Since(start) > indexWorth && time.Since(info.ModTime()) > 2*time.Second {
		remember(key, list)
	}
	return list, err
}

func recall(key string) ([]archiveEntry, bool) {
	if !serverMode {
		remembered.lock.Lock()
		defer remembered.lock.Unlock()
		list, found := remembered.lists[key]
		return list, found
	}
	file, err := indexFile(key)
	if err != nil {
		return nil, false
	}
	input, err := os.Open(file)
	if err != nil {
		return nil, false
	}
	defer input.Close()
	var list []archiveEntry
	return list, gob.NewDecoder(input).Decode(&list) == nil
}

func remember(key string, list []archiveEntry) {
	if !serverMode {
		remembered.lock.Lock()
		defer remembered.lock.Unlock()
		if remembered.lists == nil {
			remembered.lists = map[string][]archiveEntry{}
		}
		remembered.lists[key] = list
		remembered.order = append(remembered.order, key)
		if len(remembered.order) > indexCount {
			delete(remembered.lists, remembered.order[0])
			remembered.order = remembered.order[1:]
		}
		return
	}
	file, err := indexFile(key)
	if err != nil {
		return
	}
	output, err := os.CreateTemp(filepath.Dir(file), "new-")
	if err != nil {
		return
	}
	err = gob.NewEncoder(output).Encode(list)
	if closed := output.Close(); err == nil {
		err = closed
	}
	if err == nil {
		err = os.Rename(output.Name(), file)
	}
	if err != nil {
		_ = os.Remove(output.Name())
	}
	forgetOld(filepath.Dir(file))
}

// indexFile: a megjegyzett lista helye, egy csak nekünk elérhető mappában.
func indexFile(key string) (string, error) {
	dir := filepath.Join(os.TempDir(), fmt.Sprintf("commander-index-%d", os.Getuid()))
	if err := os.Mkdir(dir, 0o700); err != nil && !os.IsExist(err) {
		return "", err
	}
	info, err := os.Lstat(dir)
	if err != nil {
		return "", err
	}
	if !info.IsDir() || info.Mode().Perm() != 0o700 || !ownedByUs(info) { // más készítette előre: abban nem bízunk
		return "", os.ErrPermission
	}
	sum := sha256.Sum256([]byte(key))
	return filepath.Join(dir, hex.EncodeToString(sum[:])), nil
}

func forgetOld(dir string) {
	entries, _ := os.ReadDir(dir)
	infos := []os.FileInfo{}
	for _, entry := range entries {
		if info, err := entry.Info(); err == nil {
			infos = append(infos, info)
		}
	}
	sort.Slice(infos, func(i, j int) bool { return infos[i].ModTime().After(infos[j].ModTime()) })
	for i, info := range infos {
		if i >= indexCount || time.Since(info.ModTime()) > 24*time.Hour {
			_ = os.Remove(filepath.Join(dir, info.Name()))
		}
	}
}
