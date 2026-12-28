package main

import (
	"encoding/json"
	"os"
	"path/filepath"
	"strconv"
	"testing"
)

// A Ctrl+A útja: a lista mutatja az attribútumokat, az attributes művelet átállítja, a többi bit marad.
func TestWindowsAttributes(t *testing.T) {
	folder := t.TempDir()
	file := filepath.Join(folder, "árvíztűrő.txt")
	if err := os.WriteFile(file, []byte("x"), 0o600); err != nil {
		t.Fatal(err)
	}
	if err := os.Mkdir(filepath.Join(folder, "mappa"), 0o700); err != nil {
		t.Fatal(err)
	}
	base := localFiles{}.client(folder)
	request := func(params map[string]string) (int, map[string]any) {
		t.Helper()
		code, data := ask(t, params, nil)
		answer := map[string]any{}
		if err := json.Unmarshal(data, &answer); err != nil {
			t.Fatalf("%d %.300s", code, data)
		}
		return code, answer
	}
	attributes := func(name string) float64 {
		t.Helper()
		code, answer := request(map[string]string{"action": "list", "path": base})
		if code != 200 {
			t.Fatal(code, answer)
		}
		for _, raw := range answer["items"].([]any) {
			if item := raw.(map[string]any); item["name"] == name {
				found, ok := item["attributes"].(float64)
				if !ok {
					t.Fatalf("%s: no attributes: %v", name, item)
				}
				return found
			}
		}
		t.Fatalf("%s is missing", name)
		return 0
	}
	change := func(data string, set, clear int, stamp string) {
		t.Helper()
		code, answer := request(map[string]string{"action": "attributes", "path": base, "data": data, "set": "0", "clear": "0",
			"fileset": strconv.Itoa(set), "fileclear": strconv.Itoa(clear), "time": stamp})
		if code != 200 || len(answer["errors"].([]any)) != 0 {
			t.Fatal(code, answer)
		}
	}
	change(`["árvíztűrő.txt","mappa"]`, 1|2|4, 32, "1600000000")
	if got := attributes("árvíztűrő.txt"); got != 7 {
		t.Fatalf("file: %v", got)
	}
	if got := attributes("mappa"); got != 7 {
		t.Fatalf("directory: %v", got)
	}
	info, err := os.Stat(file)
	if err != nil || info.ModTime().Unix() != 1600000000 {
		t.Fatal("time of a read-only file", info, err)
	}
	change(`["árvíztűrő.txt"]`, 32, 1, "") // csak amit kérnek
	if got := attributes("árvíztűrő.txt"); got != 2|4|32 {
		t.Fatalf("file after the second change: %v", got)
	}
	change(`["árvíztűrő.txt","mappa"]`, 0, 1|2|4|32, "")
	if got := attributes("árvíztűrő.txt"); got != 0 {
		t.Fatalf("cleared: %v", got)
	}
	if info, err := os.Stat(filepath.Join(folder, "mappa")); err != nil || !info.IsDir() {
		t.Fatal("the directory is broken", err)
	}
}

// TestWindowsUpperCase: egy mappa átnevezése, ha csak a kis- és nagybetűk változnak: ne magába akarja tenni.
func TestWindowsUpperCase(t *testing.T) {
	setup(t)
	root := t.TempDir()
	must(t, os.MkdirAll(filepath.Join(root, "alma", "x"), 0o755))
	base := toClient(root)
	if last := work(t, "move", base, []string{"alma"}, base+"/ALMA", "ask"); last["done"] != true {
		t.Fatalf("%v", last)
	}
	entries, err := os.ReadDir(root)
	must(t, err)
	if len(entries) != 1 || entries[0].Name() != "ALMA" {
		t.Fatalf("%v", entries)
	}
	if code, data := ask(t, map[string]string{"action": "scan", "path": base, "data": `["ALMA"]`, "target": base + "/ALMA", "move": "1"}, nil); code != 400 {
		t.Fatalf("moved to itself: %s", data)
	}
}
