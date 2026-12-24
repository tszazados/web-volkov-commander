package main

import (
	"encoding/json"
	"os"
	"path/filepath"
	"sort"
	"strings"
	"testing"
)

// lists: a csomagok nevei; csoportonként rendezve, a záró üzenettel együtt.
func lists(t *testing.T, answer, base string) (string, map[string]any) {
	t.Helper()
	groups := []string{}
	last := map[string]any{}
	for _, line := range strings.Split(answer, "\n") {
		if strings.TrimSpace(line) == "" {
			continue
		}
		var message struct{ List []struct{ Found string } }
		must(t, json.Unmarshal([]byte(line), &message))
		last = map[string]any{}
		must(t, json.Unmarshal([]byte(line), &last))
		names := []string{}
		for _, item := range message.List {
			names = append(names, strings.TrimPrefix(item.Found, base+"/"))
		}
		if len(names) > 0 {
			sort.Strings(names)
			groups = append(groups, strings.Join(names, " "))
		}
	}
	if last["done"] != true {
		t.Fatalf("unfinished: %s", answer)
	}
	return strings.Join(groups, " | "), last
}

func TestDuplicates(t *testing.T) {
	setup(t)
	dir := t.TempDir()
	big := strings.Repeat("0123456789abcdef", 200<<10/16*20) // 4 MB
	for name, content := range map[string]string{
		"a.txt": "alma", "sub/b.txt": "alma", "sub/deep/c.log": "alma", "mas.txt": "alne", // azonos méret, más tartalom
		"nagy1.bin": big, "sub/nagy2.bin": big, "sub/nagy3.bin": big[:len(big)-1] + "X", // csak a vége más
		"ures1": "", "ures2": "", "egyedi": "egyetlen",
		"kihagy/d.txt": "alma",
	} {
		must(t, os.MkdirAll(filepath.Dir(filepath.Join(dir, name)), 0o755))
		must(t, os.WriteFile(filepath.Join(dir, name), []byte(content), 0o644))
	}
	must(t, os.Link(filepath.Join(dir, "a.txt"), filepath.Join(dir, "z-kemeny.txt")))
	must(t, os.Symlink("a.txt", filepath.Join(dir, "link.txt")))
	for _, test := range []struct{ mask, options, want string }{
		{"*.*", `{"exclude":"kihagy"}`, "nagy1.bin sub/nagy2.bin | a.txt sub/b.txt sub/deep/c.log"},
		{"*.txt", "", "a.txt kihagy/d.txt sub/b.txt"},
		{"*.*", `{"minSize":1000}`, "nagy1.bin sub/nagy2.bin"},
		{"*.*", `{"depth":0}`, ""},
		{"*.*", `{"only":["sub"]}`, "sub/b.txt sub/deep/c.log"},
	} {
		_, answer := ask(t, map[string]string{"action": "duplicates", "path": toClient(dir), "mask": test.mask, "options": test.options}, nil)
		if got, _ := lists(t, string(answer), toClient(dir)); got != test.want {
			t.Errorf("%+v found %q", test, got)
		}
	}
	must(t, os.Remove(filepath.Join(dir, "kihagy/d.txt")))
	run(t, dir, "tar", "-czf", filepath.Join(dir, "x.tar.gz"), "a.txt", "sub", "mas.txt")
	_, answer := ask(t, map[string]string{"action": "duplicates", "path": toClient(dir) + "/x.tar.gz", "mask": "*.*"}, nil)
	if got, _ := lists(t, string(answer), toClient(dir)+"/x.tar.gz"); got != "a.txt sub/b.txt sub/deep/c.log" {
		t.Errorf("in tar: %q", got)
	}
}

func TestFindInArchives(t *testing.T) {
	setup(t)
	needs(t, "zip")
	dir := t.TempDir()
	write := func(name, content string) {
		must(t, os.MkdirAll(filepath.Dir(filepath.Join(dir, name)), 0o755))
		must(t, os.WriteFile(filepath.Join(dir, name), []byte(content), 0o644))
	}
	write("s/egy.txt", "elso alma")
	write("s/m/ketto.txt", "korte")
	write("s/m/n/harom.txt", "alma megint")
	run(t, dir+"/s", "zip", "-qr", "../belso.zip", ".")
	run(t, dir, "tar", "-czf", "kulso.tar.gz", "belso.zip", "s/m/n/harom.txt", "s/egy.txt")
	run(t, dir+"/s", "zip", "-qr", "-P", "titok", "../zart.zip", "egy.txt")
	run(t, dir+"/s", "zip", "-qr", "../doksi.docx", "egy.txt")
	write("rossz.zip", "ez nem zip")
	must(t, os.RemoveAll(filepath.Join(dir, "s")))
	before, _ := filepath.Glob(filepath.Join(os.TempDir(), "commander-*"))

	all := "belso.zip/egy.txt belso.zip/m/ketto.txt belso.zip/m/n/harom.txt kulso.tar.gz/belso.zip/egy.txt kulso.tar.gz/belso.zip/m/ketto.txt kulso.tar.gz/belso.zip/m/n/harom.txt kulso.tar.gz/s/egy.txt kulso.tar.gz/s/m/n/harom.txt zart.zip/egy.txt"
	for _, test := range []struct{ mask, text, options, want string }{
		{"*.txt", "", `{"archives":true}`, all},
		{"*.txt", "YWxtYQ==", `{"archives":true}`, "belso.zip/egy.txt belso.zip/m/n/harom.txt kulso.tar.gz/belso.zip/egy.txt kulso.tar.gz/belso.zip/m/n/harom.txt kulso.tar.gz/s/egy.txt kulso.tar.gz/s/m/n/harom.txt"},
		{"*.txt", "YWxtYQ==", `{"archives":true,"without":true}`, "belso.zip/m/ketto.txt kulso.tar.gz/belso.zip/m/ketto.txt"},
		{"*.txt", "", `{"archives":true,"depth":1}`, "belso.zip/egy.txt zart.zip/egy.txt"},
		{"*.txt", "", "", ""},
	} {
		_, answer := ask(t, map[string]string{"action": "findfiles", "path": toClient(dir), "mask": test.mask, "text": test.text, "options": test.options}, nil)
		if got := foundNames(t, string(answer), toClient(dir)); got != test.want {
			t.Errorf("%+v found\n%q", test, got)
		}
		if test.text != "" && !strings.Contains(string(answer), `"locked":1`) {
			t.Errorf("the locked archive is not reported: %s", answer)
		}
	}
	must(t, os.Symlink(os.TempDir(), filepath.Join(dir, "mappalink")))
	_, answer := ask(t, map[string]string{"action": "findfiles", "path": toClient(dir), "mask": "*.*", "options": `{"bulk":true}`}, nil)
	if got, _ := lists(t, string(answer), toClient(dir)); got != "belso.zip doksi.docx kulso.tar.gz rossz.zip zart.zip" {
		t.Errorf("bulk: %q", got)
	}
	if after, _ := filepath.Glob(filepath.Join(os.TempDir(), "commander-*")); len(after) > len(before) {
		t.Errorf("temporary files left: %v", after)
	}
}
