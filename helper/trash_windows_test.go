package main

import (
	"encoding/json"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

// A Lomtár igazi: amit ide teszünk, azt a Windows is a saját tartalmának mutatja, a régi helyével együtt.
func TestWindowsRecycleBin(t *testing.T) {
	folder, err := os.MkdirTemp(os.Getenv("USERPROFILE"), "commander-trash")
	if err != nil {
		t.Fatal(err)
	}
	defer os.RemoveAll(folder)
	act := func(action, mode string, paths ...string) map[string]any {
		t.Helper()
		items := []map[string]string{}
		for _, path := range paths {
			items = append(items, map[string]string{"from": path})
		}
		data, _ := json.Marshal(items)
		_, answer := ask(t, map[string]string{"action": action, "data": string(data), "mode": mode}, nil)
		lines := strings.Split(strings.TrimSpace(string(answer)), "\n")
		last := map[string]any{}
		if err := json.Unmarshal([]byte(lines[len(lines)-1]), &last); err != nil {
			t.Fatalf("%s", answer)
		}
		return last
	}
	find := func(path string) string {
		t.Helper()
		_, answer := ask(t, map[string]string{"action": "trashlist"}, nil)
		var list struct{ Items []struct{ ID, Path string } }
		if err := json.Unmarshal(answer, &list); err != nil {
			t.Fatalf("%s", answer)
		}
		for _, item := range list.Items {
			if item.Path == path {
				return item.ID
			}
		}
		return ""
	}
	file, inside := filepath.Join(folder, "árvíztűrő.txt"), filepath.Join(folder, "mappa", "x.txt")
	if os.WriteFile(file, []byte("egy"), 0o600) != nil || os.Mkdir(filepath.Dir(inside), 0o700) != nil || os.WriteFile(inside, []byte("kettő"), 0o600) != nil {
		t.Fatal("can't write")
	}
	if answer := act("trash", "ask", toClient(file), toClient(filepath.Dir(inside))); answer["done"] != true {
		t.Fatal(answer)
	}
	if _, err := os.Lstat(file); err == nil {
		t.Fatal("the file is still there")
	}
	script := `[Console]::OutputEncoding = [Text.Encoding]::UTF8; $bin = (New-Object -ComObject Shell.Application).Namespace(10); foreach ($item in $bin.Items()) { $bin.GetDetailsOf($item, 0) + '|' + $bin.GetDetailsOf($item, 1) }`
	shown, err := exec.Command("powershell", "-NoProfile", "-Command", script).CombinedOutput()
	if err != nil {
		t.Fatalf("%v: %s", err, shown)
	}
	names := strings.ReplaceAll(string(shown), ".txt|", "|") // az ismert kiterjesztéseket az Intéző alapból elrejti
	for _, line := range []string{"árvíztűrő|" + folder, "mappa|" + folder} {
		if !strings.Contains(names, line) {
			t.Errorf("Windows doesn't show %q in: %s", line, shown)
		}
	}
	if os.WriteFile(file, []byte("másik"), 0o600) != nil {
		t.Fatal("can't write")
	}
	if answer := act("trashrestore", "ask", find(toClient(file))); answer["exists"] != true {
		t.Fatal(answer)
	}
	if answer := act("trashrestore", "overwrite", find(toClient(file)), find(toClient(filepath.Dir(inside)))); answer["done"] != true {
		t.Fatal(answer)
	}
	for path, content := range map[string]string{file: "egy", inside: "kettő"} {
		if data, err := os.ReadFile(path); err != nil || string(data) != content {
			t.Fatalf("%s: %q %v", path, data, err)
		}
	}
	if answer := act("trash", "ask", toClient(filepath.Dir(inside))); answer["done"] != true {
		t.Fatal(answer)
	}
	if answer := act("trashpurge", "ask", find(toClient(filepath.Dir(inside)))); answer["done"] != true {
		t.Fatal(answer)
	}
	if find(toClient(filepath.Dir(inside))) != "" {
		t.Fatal("it is still in the Recycle Bin")
	}
	if answer := act("trash", "ask", toClient(`C:\$Recycle.Bin`)); answer["notrash"] != true {
		t.Fatal(answer)
	}
}

func TestWindowsRecycleInfo(t *testing.T) {
	stamp := time.Unix(1700000000, 0)
	path, size, when, ok := parseRecycleInfo(recycleInfo(trashed{path: `C:\Users\á\x.txt`, size: 1234567890123, time: stamp}))
	if !ok || path != `C:\Users\á\x.txt` || size != 1234567890123 || !when.Equal(stamp) {
		t.Fatal(path, size, when, ok)
	}
	if _, _, _, ok := parseRecycleInfo([]byte("rubbish")); ok {
		t.Fatal("it accepted rubbish")
	}
}
