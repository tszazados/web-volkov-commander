package main

import (
	"bytes"
	"encoding/base64"
	"encoding/json"
	"os"
	"path/filepath"
	"runtime"
	"sort"
	"strings"
	"testing"
	"time"
)

// TestRemoteTools: a keresés, a duplikátumok, a Ctrl+B, a méretek és az archívumok ugyanazt adják hálózaton, mint ezen a gépen.
func TestRemoteTools(t *testing.T) {
	if runtime.GOOS == "windows" {
		t.Skip("the test server's paths are Unix paths")
	}
	needs(t, "zip")
	t.Run("sftp", func(t *testing.T) {
		setup(t)
		root := t.TempDir()
		addSite(t, site{Name: "work", Host: "127.0.0.1", Port: startServer(t, "", nil).port, User: "anna", Path: root}, "")
		acceptKey(t)
		connect(t, map[string]string{"password": testPassword})
		sameTools(t, root, "net:work"+root)
	})
	for name, test := range map[string]struct{ dos, secure bool }{"ftp": {false, false}, "ftps": {false, true}, "ftp-dos": {true, false}} {
		t.Run(name, func(t *testing.T) {
			setup(t)
			server := startFTP(t, test.dos, test.secure)
			ftpLogin(t, ftpCase{protocol: map[bool]string{true: protocolFTPS, false: protocolFTP}[test.secure], port: server.port, base: "/"})
			sameTools(t, server.root, "net:work")
		})
	}
}

func sameTools(t *testing.T, root, base string) {
	t.Helper()
	write := func(name, content string) {
		must(t, os.MkdirAll(filepath.Dir(filepath.Join(root, name)), 0o755))
		must(t, os.WriteFile(filepath.Join(root, name), []byte(content), 0o644))
	}
	big := strings.Repeat("0123456789abcdef", 200<<10)
	write("alma.txt", "Egy ÁRVÍZTŰRŐ tükör\nmásodik sor 123\n")
	write("sub/árvíz tűrő.txt", "alma")
	write("sub/deep/[x] 100% #1;v2.log", "alma")
	write("nagy1.bin", big+"needle")
	write("sub/nagy2.bin", big+"needle")
	write("sub/nagy3.bin", big+"needlX")
	write("üres", "")
	write("s/egy.txt", "elso alma")
	write("s/m/ketto.txt", "korte")
	run(t, root+"/s", "zip", "-qr", "../belso.zip", ".")
	run(t, root, "tar", "-czf", "kulso.tar.gz", "belso.zip", "s/egy.txt")
	must(t, os.Mkdir(filepath.Join(root, "semmi"), 0o755))
	old := time.Date(2020, 1, 2, 3, 4, 0, 0, time.UTC)
	must(t, os.Chtimes(filepath.Join(root, "alma.txt"), old, old))

	// Egy kérés válaszának sorai, a mappa neve nélkül, rendezve.
	answer := func(from string, params map[string]string) string {
		params["path"] = from
		if params["action"] == "sizes" {
			data, _ := json.Marshal([]string{from + "/sub", from + "/s", from + "/belso.zip/m"})
			params["data"] = string(data)
		}
		_, data := ask(t, params, nil)
		quoted, _ := json.Marshal(from)
		text := strings.ReplaceAll(string(data), strings.Trim(string(quoted), `"`), "")
		found := []string{}
		for _, line := range strings.Split(text, "\n") {
			var message map[string]any
			if json.Unmarshal([]byte(line), &message) != nil || len(message) == 0 {
				continue
			}
			for _, item := range append([]any{message}, listOf(message["list"])...) {
				if fields, _ := item.(map[string]any); fields != nil {
					name, _ := fields["found"].(string)
					for _, key := range []string{"error", "done", "sizes", "locked", "broken", "limited"} {
						if value, ok := fields[key]; ok {
							encoded, _ := json.Marshal(value)
							name += " " + key + "=" + string(encoded)
						}
					}
					if name != "" {
						found = append(found, name)
					}
				}
			}
		}
		if !strings.Contains(text, `"done":true`) {
			t.Errorf("unfinished: %v: %s", params, text)
		}
		sort.Strings(found)
		return strings.Join(found, "\n")
	}
	encode := func(text string) string { return base64.StdEncoding.EncodeToString([]byte(text)) }
	for _, params := range []map[string]string{
		{"action": "findfiles", "mask": "*.txt"},
		{"action": "findfiles", "mask": "*.*", "options": `{"depth":1,"exclude":"s"}`},
		{"action": "findfiles", "mask": "*.*", "options": `{"minSize":3000000}`},
		{"action": "findfiles", "mask": "*.*", "options": `{"before":1600000000}`},
		{"action": "findfiles", "mask": "*.*", "text": encode("alma")},
		{"action": "findfiles", "mask": "*.*", "text": encode("árvíztűrő")},
		{"action": "findfiles", "mask": "*.bin", "text": encode("needle$"), "options": `{"regex":true}`},
		{"action": "findfiles", "mask": "*.txt", "options": `{"archives":true}`},
		{"action": "findfiles", "mask": "*.txt", "text": encode("alma"), "options": `{"archives":true}`},
		{"action": "findfiles", "mask": "*.*", "options": `{"bulk":true}`},
		{"action": "duplicates", "mask": "*.*"},
		{"action": "duplicates", "mask": "*.*", "options": `{"minSize":1000,"exclude":"sub"}`},
		{"action": "sizes"},
	} {
		want := answer(toClient(root), params)
		if got := answer(base, params); got != want {
			t.Errorf("%v\nhere:\n%s\nthere:\n%s", params, want, got)
		}
		if strings.Count(want, "\n") < 1 && params["action"] != "sizes" && !strings.Contains(params["options"], "sub") {
			t.Errorf("%v proves nothing: %s", params, want)
		}
	}

	// Csoportos átnevezés: két név cseréje egy ideiglenes néven át, ahogy a böngésző kéri.
	move := func(from, to string) {
		t.Helper()
		data, _ := json.Marshal([]map[string]any{{"from": base + "/" + from, "to": base + "/" + to, "size": 1, "dir": false}})
		if _, reply := ask(t, map[string]string{"action": "move", "data": string(data), "mode": "ask"}, nil); bytes.Contains(reply, []byte(`"error"`)) {
			t.Errorf("rename %s to %s: %s", from, to, reply)
		}
	}
	move("alma.txt", "x~tmp")
	move("sub/árvíz tűrő.txt", "alma.txt")
	move("x~tmp", "sub/árvíz tűrő.txt")
	first, _ := os.ReadFile(filepath.Join(root, "alma.txt"))
	second, _ := os.ReadFile(filepath.Join(root, "sub/árvíz tűrő.txt"))
	if string(first) != "alma" || !strings.HasPrefix(string(second), "Egy ") {
		t.Errorf("the swap is wrong: %q, %q", first, second)
	}
	move("sub/deep/[x] 100% #1;v2.log", "sub/deep/[X] 100% #1;v2.log") // csak a betű mérete más
	if _, err := os.Stat(filepath.Join(root, "sub/deep/[X] 100% #1;v2.log")); err != nil {
		t.Error(err)
	}
}

func listOf(value any) []any {
	list, _ := value.([]any)
	return list
}
