package main

import (
	"crypto/sha256"
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func TestTree(t *testing.T) {
	setup(t)
	dir := t.TempDir()
	for _, name := range []string{"a.txt", "sub/b.txt", "sub/k.log", "tilos/c.txt", "kihagy/d.txt"} {
		must(t, os.MkdirAll(filepath.Dir(filepath.Join(dir, name)), 0o755))
		must(t, os.WriteFile(filepath.Join(dir, name), []byte(name), 0o644))
	}
	must(t, os.Mkdir(filepath.Join(dir, "ures"), 0o755))
	must(t, os.Symlink("sub", filepath.Join(dir, "mappalink")))
	must(t, os.Symlink("a.txt", filepath.Join(dir, "fajllink")))
	must(t, os.Symlink("nincs", filepath.Join(dir, "torott")))
	must(t, os.Chmod(filepath.Join(dir, "tilos"), 0))
	defer os.Chmod(filepath.Join(dir, "tilos"), 0o755)
	list := func(path, mask, options string) (string, map[string]any) {
		_, answer := ask(t, map[string]string{"action": "tree", "path": path, "mask": mask, "options": options}, nil)
		names, last := []string{}, map[string]any{}
		for _, line := range strings.Split(strings.TrimSpace(string(answer)), "\n") {
			var message struct {
				List []struct {
					Found              string
					Dir, Other, Unread bool
				}
			}
			must(t, json.Unmarshal([]byte(line), &message))
			last = map[string]any{}
			must(t, json.Unmarshal([]byte(line), &last))
			for _, item := range message.List {
				name := strings.TrimPrefix(item.Found, path+"/")
				if item.Dir {
					name += "/"
				}
				if item.Other {
					name += "?"
				}
				if item.Unread {
					name += "!"
				}
				names = append(names, name)
			}
		}
		if last["done"] != true {
			t.Fatalf("unfinished: %s", answer)
		}
		return strings.Join(names, " "), last
	}
	want := "a.txt fajllink mappalink? sub/ sub/b.txt sub/k.log tilos/! torott? ures/"
	if os.Geteuid() == 0 { // a rootnak minden olvasható
		want = strings.Replace(want, "tilos/!", "tilos/ tilos/c.txt", 1)
	}
	if got, _ := list(toClient(dir), "*.*", `{"exclude":"kihagy"}`); got != want {
		t.Errorf("found %q", got)
	}
	if got, _ := list(toClient(dir), "*.log", `{"exclude":"kihagy tilos","depth":0}`); got != "mappalink? sub/ torott? ures/" {
		t.Errorf("mask: %q", got)
	}
	run(t, dir, "tar", "-czf", filepath.Join(dir, "x.tar.gz"), "a.txt", "sub")
	if got, _ := list(toClient(dir)+"/x.tar.gz", "*.*", ""); got != "a.txt sub/ sub/b.txt sub/k.log" {
		t.Errorf("archive: %q", got)
	}
	if _, answer := ask(t, map[string]string{"action": "tree", "path": toClient(dir) + "/nincs", "mask": "*.*"}, nil); !strings.Contains(string(answer), "not found") {
		t.Errorf("missing: %s", answer)
	}
}

func TestDigests(t *testing.T) {
	setup(t)
	dir := t.TempDir()
	big := strings.Repeat("0123456789abcdef", 200<<10)
	must(t, os.Mkdir(filepath.Join(dir, "sub"), 0o755))
	must(t, os.WriteFile(filepath.Join(dir, "a"), []byte(big), 0o644))
	must(t, os.WriteFile(filepath.Join(dir, "sub/b"), []byte(big), 0o644))
	must(t, os.WriteFile(filepath.Join(dir, "c"), []byte(big[1:]+"x"), 0o644))
	must(t, os.WriteFile(filepath.Join(dir, "ures"), nil, 0o644))
	run(t, dir, "tar", "-czf", filepath.Join(dir, "x.tar.gz"), "a", "sub", "c")
	for _, root := range []string{toClient(dir), toClient(dir) + "/x.tar.gz"} {
		_, answer := ask(t, map[string]string{"action": "digests", "path": root, "data": `["c","sub/b","a","nincs"]`}, nil)
		sums := map[int]string{}
		failed := 0
		for _, line := range strings.Split(strings.TrimSpace(string(answer)), "\n") {
			var message struct {
				At         *int
				Sum, Error string
			}
			must(t, json.Unmarshal([]byte(line), &message))
			if message.Error != "" {
				failed = *message.At
			} else if message.Sum != "" {
				sums[*message.At] = message.Sum
			}
		}
		if len(sums) != 3 || sums[1] != sums[2] || sums[0] == sums[1] || failed != 3 {
			t.Errorf("%s: %v %d", root, sums, failed)
		}
		// Az igazi SHA-256, amilyet a sha256sum is ad.
		_, answer = ask(t, map[string]string{"action": "checksums", "path": root, "data": `["nincs","a"]`}, nil)
		if want := fmt.Sprintf(`"%x"`, sha256.Sum256([]byte(big))); !strings.Contains(string(answer), want) || !strings.Contains(string(answer), `"error":"File not found"`) || !strings.Contains(string(answer), `"done":true`) {
			t.Errorf("%s: %s", root, answer)
		}
	}
}

// TestUnread: egy nem olvasható mappa nem tűnik el szó nélkül, és nem lesz belőle üres másolat.
func TestUnread(t *testing.T) {
	dir := t.TempDir()
	closed := filepath.Join(dir, "a", "closed")
	must(t, os.MkdirAll(closed, 0o755))
	must(t, os.WriteFile(filepath.Join(closed, "x"), nil, 0o644))
	must(t, os.Chmod(closed, 0))
	defer os.Chmod(closed, 0o755)
	if _, err := os.ReadDir(closed); err == nil {
		t.Skip("everything can be read here")
	}
	_, answer := ask(t, map[string]string{"action": "scan", "path": toClient(dir), "data": `["a"]`, "target": toClient(dir) + "/b"}, nil)
	if text := string(answer); strings.Count(text, `"unread":true`) != 1 || !strings.Contains(text, `a/closed","dir":true,"size":0,"to":"`) {
		t.Errorf("scan: %s", answer)
	}
	var found struct{ Items []entry }
	must(t, json.Unmarshal(answer, &found))
	items, _ := json.Marshal(found.Items)
	_, answer = ask(t, map[string]string{"action": "copy", "data": string(items)}, nil)
	if !strings.Contains(string(answer), `"error":"Permission denied"`) || !strings.Contains(string(answer), `"stop":1`) {
		t.Errorf("copy: %s", answer)
	}
}

// sameTree: egy hálózati mappa listája és összegei a szinkronizáláshoz.
func sameTree(t *testing.T, base string) {
	t.Helper()
	_, answer := ask(t, map[string]string{"action": "tree", "path": base, "mask": "*.*"}, nil)
	names := []string{}
	for _, line := range strings.Split(strings.TrimSpace(string(answer)), "\n") {
		var message struct {
			List []struct {
				Found              string
				Dir, Other, Unread bool
				Time               int64
			}
		}
		must(t, json.Unmarshal([]byte(line), &message))
		for _, item := range message.List {
			if item.Other {
				continue
			}
			if item.Unread || (!item.Dir && item.Time == 0) {
				t.Errorf("tree: %+v", item)
			}
			if !item.Dir {
				names = append(names, strings.TrimPrefix(item.Found, base+"/"))
			}
		}
	}
	data, _ := json.Marshal(names)
	_, sums := ask(t, map[string]string{"action": "digests", "path": base, "data": string(data)}, nil)
	if len(names) == 0 || strings.Count(string(sums), `"sum"`) != len(names) || !strings.Contains(string(answer), `"done":true`) {
		t.Errorf("tree %s\ndigests %s", answer, sums)
	}
}
