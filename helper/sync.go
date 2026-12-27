package main

// Mappák összehasonlítása: egy oldal teljes, szigorú listája, és a fájlok ellenőrző összege. A két oldalt a böngésző
// veti össze, mert más-más gépen is lehetnek. Ami itt kimaradna, azt a másik oldalon törölhetné a szinkronizálás,
// ezért a nem olvasható mappa és a követhetetlen link is benne van a listában.

import (
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"io"
	"os"
	"sort"
)

const (
	treeLimit = 200000
	sumChunk  = 1 << 20 // a böngésző darabonként nem tud számolni, ezért az összeg láncolt (local.js)
)

// treeAction: {"list": [{found, dir, size, time, other, unread}]}; other: nem fájl és nem mappa, unread: nem olvasható mappa.
func treeAction(q request) error {
	w, err := newWalker(q, false)
	if err != nil {
		return err
	}
	value, err := q.param("path")
	if err != nil {
		return err
	}
	fs, root, err := q.archives.resolve(value, asFolder)
	if err != nil {
		return err
	}
	if root == "" || !leadsToDirectory(fs, root) {
		return fail("Directory not found")
	}
	entries, err := sortedEntries(fs, root)
	if err != nil {
		return err
	}
	w.stream = startStream(q)
	batch := []map[string]any{}
	count := 0
	flush := func() error {
		if len(batch) == 0 {
			return w.alive()
		}
		err := w.stream.send(map[string]any{"list": batch})
		batch = batch[:0]
		return err
	}
	var walk func(path string, entries []os.FileInfo, depth int) error
	walk = func(path string, entries []os.FileInfo, depth int) error {
		if err := w.tell(map[string]any{"scan": fs.client(path)}); err != nil {
			return err
		}
		for _, info := range entries {
			if w.options.exclude != nil && w.options.exclude.MatchString(info.Name()) {
				continue
			}
			at := place{fs.join(path, info.Name()), info, depth}
			if info.Mode()&os.ModeSymlink != 0 {
				if target, err := fs.Stat(at.path); err == nil && target.Mode().IsRegular() {
					info = renamedInfo{target, info.Name()}
				}
			}
			if info.Mode().IsRegular() && !w.options.pattern.MatchString(info.Name()) {
				continue
			}
			message := describe(fs, at.path, info)
			var below []os.FileInfo
			enter := false
			if info.IsDir() {
				if enter = w.enters(fs, at); enter {
					var err error
					if below, err = sortedEntries(fs, at.path); err != nil {
						message["unread"], enter = true, false
					}
				} else if fs.pseudo(at.path) {
					message["unread"] = true
				}
			} else if !info.Mode().IsRegular() {
				message["other"] = true
			}
			if batch = append(batch, message); len(batch) >= bulkSize {
				if err := flush(); err != nil {
					return err
				}
			}
			if count++; count >= treeLimit {
				return errFinished
			}
			if enter {
				if err := walk(at.path, below, depth+1); err != nil {
					return err
				}
			}
		}
		return nil
	}
	err = walk(root, entries, 0)
	if err != nil && err != errFinished || flush() != nil {
		return nil // a böngésző már nem figyel
	}
	message := map[string]any{}
	if err == errFinished {
		message["limit"] = true
	}
	w.finish(message)
	return nil
}

// digestsAction: a data a path mappához mért nevek; válasz fájlonként {"at": sorszám, "sum": …} vagy {"at", "error"}.
// A checksums ugyanez a szokásos, más programokkal is egyező SHA-256 összeggel.
func digestsAction(q request, sumOf func(fs filesystem, path string, buffer []byte, report func(int) error) (string, error)) error {
	value, err := q.param("path")
	if err != nil {
		return err
	}
	names := []string{}
	if json.Unmarshal([]byte(q.text("data")), &names) != nil {
		return fail("Invalid parameter: data")
	}
	fs, root, err := q.archives.resolve(value, asFolder)
	if err != nil {
		return err
	}
	w := &walker{q: q, stream: startStream(q)}
	order := make([]int, len(names))
	for i := range order {
		order[i] = i
	}
	if _, packed := fs.(*archiveFiles); packed { // elejétől a végéig, hogy egyszer kelljen kibontani
		places := make([]int, len(names))
		for i, name := range names {
			if info, err := fs.Stat(fs.join(root, name)); err == nil {
				places[i] = orderOf(info)
			}
		}
		sort.SliceStable(order, func(i, j int) bool { return places[order[i]] < places[order[j]] })
	}
	buffer := make([]byte, sumChunk)
	read := int64(0)
	for _, at := range order {
		message := map[string]any{"at": at}
		sum, err := sumOf(fs, fs.join(root, names[at]), buffer, func(count int) error {
			read += int64(count)
			return w.tell(map[string]any{"scan": fs.client(fs.join(root, names[at])), "bytes": read})
		})
		if errors.Is(err, errAborted) {
			return nil
		} else if err != nil {
			message["error"] = explain(err)
		} else {
			message["sum"] = sum
		}
		if w.stream.send(message) != nil {
			return nil
		}
	}
	w.finish(map[string]any{})
	return nil
}

func plainSum(fs filesystem, path string, buffer []byte, report func(int) error) (string, error) {
	file, _, err := openFile(fs, path)
	if err != nil {
		return "", err
	}
	defer file.Close()
	hash := sha256.New()
	for {
		count, err := io.ReadFull(file, buffer)
		if err != nil && err != io.EOF && err != io.ErrUnexpectedEOF {
			return "", err
		}
		hash.Write(buffer[:count])
		if err != nil {
			return hex.EncodeToString(hash.Sum(nil)), nil
		}
		if err := report(count); err != nil {
			return "", err
		}
	}
}

func chainedSum(fs filesystem, path string, buffer []byte, report func(int) error) (string, error) {
	file, _, err := openFile(fs, path)
	if err != nil {
		return "", err
	}
	defer file.Close()
	sum := []byte{}
	for {
		count, err := io.ReadFull(file, buffer)
		if err != nil && err != io.EOF && err != io.ErrUnexpectedEOF {
			return "", err
		}
		if count > 0 {
			hash := sha256.New()
			hash.Write(sum)
			hash.Write(buffer[:count])
			sum = hash.Sum(nil)
			if err := report(count); err != nil {
				return "", err
			}
		}
		if err != nil {
			return hex.EncodeToString(sum), nil
		}
	}
}
