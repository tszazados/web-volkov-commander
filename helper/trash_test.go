//go:build linux

package main

import (
	"encoding/json"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

// trashCall: egy lomtárművelet, és az utolsó üzenete.
func trashCall(t *testing.T, action, mode string, paths ...string) map[string]any {
	t.Helper()
	items := []map[string]string{}
	for _, path := range paths {
		items = append(items, map[string]string{"from": path})
	}
	data, _ := json.Marshal(items)
	_, answer := ask(t, map[string]string{"action": action, "data": string(data), "mode": mode}, nil)
	lines := strings.Split(strings.TrimSpace(string(answer)), "\n")
	last := map[string]any{}
	must(t, json.Unmarshal([]byte(lines[len(lines)-1]), &last))
	return last
}

func trashContent(t *testing.T) map[string]string {
	t.Helper()
	found := map[string]string{}
	for _, raw := range call(t, map[string]string{"action": "trashlist"})["items"].([]any) {
		item := raw.(map[string]any)
		found[item["path"].(string)] = item["id"].(string)
	}
	return found
}

func TestTrash(t *testing.T) {
	setup(t)
	root := t.TempDir()
	t.Setenv("XDG_DATA_HOME", filepath.Join(root, "data"))
	dir := filepath.Join(root, "work")
	write := func(name, content string) {
		must(t, os.MkdirAll(filepath.Dir(filepath.Join(dir, name)), 0o755))
		must(t, os.WriteFile(filepath.Join(dir, name), []byte(content), 0o644))
	}
	path := func(name string) string { return toClient(filepath.Join(dir, name)) }
	gone := func(name string) {
		t.Helper()
		if _, err := os.Lstat(filepath.Join(dir, name)); err == nil {
			t.Fatalf("%s is still there", name)
		}
	}
	done := func(answer map[string]any) {
		t.Helper()
		if answer["done"] != true {
			t.Fatal(answer)
		}
	}
	odd := "árvíz 100% [x]\nsor;#.txt"
	write(odd, "egy")
	write("sub/a.txt", "a")
	write("sub/deep/b.txt", "b")
	write("other/a.txt", "másik a")
	must(t, os.Symlink("sub", filepath.Join(dir, "link")))

	done(trashCall(t, "trash", "ask", path(odd), path("sub"), path("other/a.txt"), path("link")))
	for _, name := range []string{odd, "sub", "other/a.txt", "link"} {
		gone(name)
	}
	content := trashContent(t)
	if len(content) != 4 {
		t.Fatalf("%d items: %v", len(content), content)
	}

	// Ugyanaz a név még egyszer: mindkettő megmarad, és a sajátja jön vissza.
	write("sub/a.txt", "új a")
	done(trashCall(t, "trash", "ask", path("sub/a.txt")))
	if len(trashContent(t)) != 5 {
		t.Fatal("the second a.txt replaced the first")
	}
	done(trashCall(t, "trashrestore", "ask", content[path("other/a.txt")], content[path(odd)], content[path("link")]))
	expect(t, filepath.Join(dir, "other/a.txt"), "másik a")
	expect(t, filepath.Join(dir, odd), "egy")
	if target, _ := os.Readlink(filepath.Join(dir, "link")); target != "sub" {
		t.Fatalf("the link leads to %q", target)
	}

	// Ami a helyén van, azt csak kérésre írja felül; mappát sosem.
	second := trashContent(t)[path("sub/a.txt")]
	write("sub/a.txt", "harmadik")
	if answer := trashCall(t, "trashrestore", "ask", second); answer["exists"] != true {
		t.Fatal(answer)
	}
	if answer := trashCall(t, "trashrestore", "ask", content[path("sub")]); answer["error"] != "A directory with this name already exists" {
		t.Fatal(answer)
	}
	done(trashCall(t, "trashrestore", "overwrite", second))
	expect(t, filepath.Join(dir, "sub/a.txt"), "új a")
	must(t, os.RemoveAll(filepath.Join(dir)))
	done(trashCall(t, "trashrestore", "ask", content[path("sub")])) // a régi mappája is újra elkészül
	expect(t, filepath.Join(dir, "sub/deep/b.txt"), "b")

	// Végleges törlés: a csak olvasható mappával is, de a linkek célja nélkül, és csak a lomtárból.
	write("sub/keep.txt", "k")
	must(t, os.Symlink(filepath.Join(dir, "outside"), filepath.Join(dir, "sub/deep/link")))
	write("outside/safe.txt", "s")
	must(t, os.Chmod(filepath.Join(dir, "sub/deep"), 0o500))
	done(trashCall(t, "trash", "ask", path("sub")))
	for _, wrong := range []string{path("outside"), path("outside/safe.txt"), content[path("sub")] + "/deep", filepath.Dir(content[path("sub")])} {
		if answer := trashCall(t, "trashpurge", "ask", wrong); answer["error"] != "It is not in the trash any more" {
			t.Fatalf("%s: %v", wrong, answer)
		}
	}
	done(trashCall(t, "trashpurge", "ask", trashContent(t)[path("sub")]))
	expect(t, filepath.Join(dir, "outside/safe.txt"), "s")
	if left := trashContent(t); len(left) != 0 {
		t.Fatalf("left in the trash: %v", left)
	}
	for _, folder := range []string{"files", "info"} {
		if entries, err := os.ReadDir(filepath.Join(root, "data/Trash", folder)); err != nil || len(entries) != 0 {
			t.Fatalf("%s: %v %v", folder, entries, err)
		}
	}

	// Ami nem mehet oda.
	for name, reason := range map[string]string{"data": "The trash itself is in this directory", "data/Trash/files/x": "It is already in the trash"} {
		if name == "data/Trash/files/x" {
			must(t, os.WriteFile(filepath.Join(root, name), nil, 0o644))
		}
		if answer := trashCall(t, "trash", "ask", toClient(filepath.Join(root, name))); answer["notrash"] != true || answer["error"] != reason {
			t.Fatalf("%s: %v", name, answer)
		}
	}
	if answer := trashCall(t, "trash", "ask", path("nincs")); answer["error"] != "File not found" || answer["notrash"] == true {
		t.Fatal(answer)
	}
	long := strings.Repeat("ő", 125) + ".txt"
	write(long, "hosszú")
	done(trashCall(t, "trash", "ask", path(long)))
	done(trashCall(t, "trashrestore", "ask", trashContent(t)[path(long)]))
	expect(t, filepath.Join(dir, long), "hosszú")
}
