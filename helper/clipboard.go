package main

// A vágólap: a Commanderben Ctrl+C-vel kijelölt fájlokat a böngésző nem tudja úgy a vágólapra tenni, hogy az
// Intézőben is be lehessen illeszteni őket, a segédprogram igen. Ami nem ezen a gépen van, azt a Commander előbb
// egy átmeneti mappába tölti le (clipfolder).

import (
	"os"
	"path/filepath"
	"time"
)

const (
	clipboardFolder = "web-commander-clipboard"
	clipboardKeep   = 24 * time.Hour // egy lassú beillesztés közben se tűnjenek el
)

// clipboardAction: found hamis, ha nem ilyen kérés.
func clipboardAction(q request) (result any, found bool, err error) {
	switch q.text("action") {
	case "clipboard": // data: útvonalak ezen a gépen; cut: áthelyezésre
		var paths []string
		if err := q.list(&paths); err != nil {
			return nil, true, err
		}
		if len(paths) == 0 {
			return nil, true, fail("Invalid parameter: data")
		}
		files := []string{}
		for _, path := range paths {
			fs, file, err := q.archives.resolve(path, asFile)
			if err != nil {
				return nil, true, err
			}
			if fs != (localFiles{}) {
				return nil, true, fail("Only the files of this computer can be put on the clipboard")
			}
			if _, err := os.Lstat(file); err != nil {
				return nil, true, err
			}
			files = append(files, file)
		}
		serial, err := putOnClipboard(files, q.text("cut") == "1")
		return map[string]any{"serial": serial}, true, err
	case "clipserial": // változott-e azóta a vágólap
		return map[string]any{"serial": clipboardSerial()}, true, nil
	case "clipfolder":
		folder, err := newClipboardFolder()
		if err != nil {
			return nil, true, err
		}
		return map[string]any{"path": toClient(folder)}, true, nil
	}
	return nil, false, nil
}

func newClipboardFolder() (string, error) {
	base := filepath.Join(os.TempDir(), clipboardFolder)
	if err := os.MkdirAll(base, 0o700); err != nil {
		return "", err
	}
	entries, _ := os.ReadDir(base)
	for _, entry := range entries {
		if info, err := entry.Info(); err == nil && time.Since(info.ModTime()) > clipboardKeep {
			_ = os.RemoveAll(filepath.Join(base, entry.Name()))
		}
	}
	return os.MkdirTemp(base, "")
}
