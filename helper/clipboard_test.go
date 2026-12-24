package main

import (
	"os"
	"path/filepath"
	"testing"
	"time"
)

func TestClipboardFolder(t *testing.T) {
	t.Setenv("TMPDIR", t.TempDir())
	t.Setenv("TMP", t.TempDir())
	old, err := newClipboardFolder()
	must(t, err)
	fresh, err := newClipboardFolder()
	must(t, err)
	must(t, os.WriteFile(filepath.Join(old, "a.txt"), nil, 0o600))
	past := time.Now().Add(-2 * clipboardKeep)
	must(t, os.Chtimes(old, past, past))
	_, err = newClipboardFolder()
	must(t, err)
	if _, err := os.Stat(old); !os.IsNotExist(err) {
		t.Error("the old folder was kept")
	}
	if _, err := os.Stat(fresh); err != nil {
		t.Error("the new folder was removed")
	}
}
