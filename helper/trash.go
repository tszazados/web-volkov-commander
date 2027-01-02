package main

// A lomtár: az F8 ide teszi, amit törölnek, és innen minden visszahozható. Ez a gép saját lomtára: Windowson a Lomtár
// (trash_windows.go), Linuxon a freedesktop.org szabványa szerinti (trash_unix.go), ezért a gép fájlkezelője is ugyanezt mutatja.
// Hálózati kapcsolaton és archívumban nincs ilyen, ott csak végleges törlés van. A szerveren ugyanez a commander/trash.php.

import (
	"errors"
	"os"
	"path/filepath"
	"strings"
	"time"
)

// noTrash: a tétel nem mehet a lomtárba; véglegesen még törölhető.
type noTrash struct{ reason string }

func (n noTrash) Error() string { return n.reason }

// trashed: a lomtár egy tétele. Az útvonalak a gép saját alakjában vannak.
type trashed struct {
	file string // ahol most van
	info string // a leírója
	path string // ahol a törlése előtt volt
	size int64
	dir  bool
	time time.Time
}

func trashListAction() (any, error) {
	items := []map[string]any{}
	for _, item := range listTrash() {
		items = append(items, map[string]any{"id": toClient(item.file), "path": toClient(item.path), "dir": item.dir, "size": item.size, "time": item.time.Unix()})
	}
	return map[string]any{"items": items}, nil
}

// trashAction: trash, trashrestore, trashpurge; tételenként, a processAction üzeneteivel.
func trashAction(q request) error {
	action := q.text("action")
	var items []entry
	if err := q.list(&items); err != nil {
		return err
	}
	stream := startStream(q)
	last := time.Time{}
	known := map[string]trashed{}
	if action != "trash" {
		for _, item := range listTrash() {
			known[item.file] = item
		}
	}
	for index, item := range items {
		mode := q.text("mode")
		if first := q.text("first"); index == 0 && first != "" {
			mode = first
		}
		report := func() error {
			if time.Since(last) < reportEvery {
				return nil
			}
			last = time.Now()
			return stream.send(map[string]any{"at": index, "bytes": 0})
		}
		if report() != nil {
			return nil
		}
		err := func() error {
			fs, path, err := q.archives.resolve(item.From, asFile)
			if err != nil {
				return err
			}
			if _, local := fs.(localFiles); !local {
				return noTrash{"There is no trash on a network connection or in an archive"}
			}
			if action == "trash" {
				if _, err := os.Lstat(path); err != nil {
					return err
				}
				return moveToTrash(canonical(fs, path))
			}
			entry, found := known[filepath.Clean(path)]
			if !found {
				return fail("It is not in the trash any more")
			}
			if action == "trashrestore" {
				return entry.restore(mode)
			}
			if err := removeTree(entry.file, report); err != nil {
				return err
			}
			return os.Remove(entry.info)
		}()
		var refused noTrash
		switch {
		case errors.Is(err, errAborted):
			return nil
		case errors.Is(err, errExists):
			_ = stream.send(map[string]any{"stop": index, "exists": true})
			return nil
		case errors.As(err, &refused):
			_ = stream.send(map[string]any{"stop": index, "notrash": true, "error": refused.reason})
			return nil
		case action == "trash" && !strings.HasPrefix(item.From, networkPrefix) && permitHelps(err): // véglegesen egy rendszergazda még törölheti
			_ = stream.send(map[string]any{"stop": index, "notrash": true, "error": explain(err)})
			return nil
		case err != nil:
			_ = stream.send(map[string]any{"stop": index, "error": explain(err)})
			return nil
		}
	}
	_ = stream.send(map[string]any{"done": true})
	return nil
}

// restore: vissza a régi helyére; ha a mappája azóta eltűnt, az is elkészül.
func (t trashed) restore(mode string) error {
	if info, err := os.Lstat(t.path); err == nil {
		switch {
		case info.IsDir():
			return fail("A directory with this name already exists")
		case t.dir:
			return fail("A file with this name already exists")
		case mode != "overwrite":
			return errExists
		}
	}
	if err := os.MkdirAll(filepath.Dir(t.path), 0o777); err != nil {
		return fail("Can't create the directory: " + explain(err))
	}
	if !sameFilesystem(localFiles{}, t.file, t.path) {
		return fail("Its old place is on another drive now")
	}
	if err := os.Rename(t.file, t.path); err != nil {
		return err
	}
	_ = os.Remove(t.info)
	return nil
}

// removeTree: végleges törlés; a linkekbe nem lép be.
func removeTree(path string, report func() error) error {
	if err := report(); err != nil {
		return errAborted
	}
	info, err := os.Lstat(path)
	if err != nil {
		return err
	}
	if info.IsDir() {
		if info.Mode().Perm()&0o700 != 0o700 { // a csak olvasható mappa is a miénk
			_ = os.Chmod(path, 0o700)
		}
		entries, err := os.ReadDir(path)
		if err != nil {
			return err
		}
		for _, entry := range entries {
			if err := removeTree(filepath.Join(path, entry.Name()), report); err != nil {
				return err
			}
		}
	}
	return os.Remove(path)
}

// insideFolder: maga a mappa vagy valami benne.
func insideFolder(path, folder string) bool {
	return samePath(path, folder) || hasPathPrefix(path, folder)
}

// shortName: csonka UTF-8 betű nélkül, legfeljebb ennyi bájt.
func shortName(name string, limit int) string {
	if len(name) <= limit {
		return name
	}
	return strings.ToValidUTF8(name[:limit], "")
}
