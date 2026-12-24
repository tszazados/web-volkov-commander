package main

import (
	"bufio"
	"encoding/base64"
	"encoding/json"
	"net"
	"net/http"
	"net/url"
	"os"
	"path/filepath"
	"sort"
	"strings"
	"testing"
	"time"
)

// foundNames: a keresés válaszából a nevek, a keresés mappájához képest.
func foundNames(t *testing.T, answer, base string) string {
	t.Helper()
	names := []string{}
	done := false
	lines := bufio.NewScanner(strings.NewReader(answer))
	lines.Buffer(nil, 1<<20)
	for lines.Scan() {
		if strings.TrimSpace(lines.Text()) == "" {
			continue
		}
		var message struct {
			Found string
			Done  bool
			Error string
		}
		if err := json.Unmarshal(lines.Bytes(), &message); err != nil {
			t.Fatalf("%v: %s", err, lines.Text())
		}
		if message.Error != "" {
			return message.Error
		}
		if message.Found != "" {
			names = append(names, strings.TrimPrefix(message.Found, base+"/"))
		}
		done = done || message.Done
	}
	if !done {
		t.Fatalf("unfinished: %s", answer)
	}
	sort.Strings(names)
	return strings.Join(names, " ")
}

// TestFind: a segédprogram és a szerver ugyanazt találja.
func TestFind(t *testing.T) {
	setup(t)
	dir := t.TempDir()
	long := strings.Repeat("x", 5<<20)
	files := map[string]string{
		"alma.txt":                "Egy ÁRVÍZTŰRŐ tükör\nmásodik sor 123\n",
		"korte.TXT":               "arviz Alma almafa\n",
		"ures.dat":                "",
		"nagy.bin":                long + "\nvege needle\n" + long,
		"latin2.txt":              "\xe1rv\xedz alma\n",
		"sub/alma.log":            "alma\n",
		"sub/deep/melyen.txt":     "tele almaval",
		"node_modules/x/alma.txt": "alma",
	}
	for name, content := range files {
		must(t, os.MkdirAll(filepath.Dir(filepath.Join(dir, name)), 0o755))
		must(t, os.WriteFile(filepath.Join(dir, name), []byte(content), 0o644))
	}
	old := time.Date(2020, 1, 2, 3, 4, 5, 0, time.UTC)
	must(t, os.Chtimes(filepath.Join(dir, "alma.txt"), old, old))

	base := ""
	if listener, err := net.Listen("tcp", "127.0.0.1:0"); err == nil {
		listener.Close()
		base = phoneServer(t, listener.Addr().String())
	}
	for _, test := range []struct{ mask, text, options, want string }{
		{"alma*", "", "", "alma.txt node_modules/x/alma.txt sub/alma.log"},
		{"*.txt", "", `{"exclude":"node_modules"}`, "alma.txt korte.TXT latin2.txt sub/deep/melyen.txt"},
		{"*.txt, *.log", "", `{"exclude":"node_modules deep"}`, "alma.txt korte.TXT latin2.txt sub/alma.log"},
		{"*.*", "", `{"depth":0}`, "alma.txt korte.TXT latin2.txt nagy.bin node_modules sub ures.dat"},
		{"*.*", "", `{"depth":1,"only":["sub"]}`, "sub sub/alma.log sub/deep"},
		{"*.*", "", `{"minSize":6000000}`, "nagy.bin"},
		{"*.*", "", `{"maxSize":0}`, "ures.dat"},
		{"*.*", "", `{"before":1600000000}`, "alma.txt"},
		{"*.txt", "", `{"after":1600000000,"exclude":"node_modules"}`, "korte.TXT latin2.txt sub/deep/melyen.txt"},
		{"*.*", "alma", `{"exclude":"node_modules"}`, "korte.TXT latin2.txt sub/alma.log sub/deep/melyen.txt"},
		{"*.*", "alma", `{"exclude":"node_modules","word":true}`, "korte.TXT latin2.txt sub/alma.log"},
		{"*.*", "Alma", `{"exclude":"node_modules","case":true}`, "korte.TXT"},
		{"*.txt", "alma", `{"exclude":"node_modules","without":true}`, "alma.txt"},
		{"*.*", "árvíztűrő", "", "alma.txt"},
		{"*.*", "árvíztűrő", `{"case":true}`, ""},
		{"*.*", `^második sor \d+$`, `{"regex":true}`, "alma.txt"},
		{"*.*", `needle$`, `{"regex":true}`, "nagy.bin"},
		{"*.*", "needle", `{"word":true}`, "nagy.bin"},
		{"*.*", "needle", "", "nagy.bin"},
		{"*.*", "(", `{"regex":true}`, "Invalid regular expression"},
	} {
		params := map[string]string{"action": "findfiles", "mask": test.mask, "text": base64.StdEncoding.EncodeToString([]byte(test.text)), "options": test.options}
		params["path"] = toClient(dir)
		_, answer := ask(t, params, nil)
		if got := foundNames(t, string(answer), toClient(dir)); got != test.want {
			t.Errorf("helper: %+v found %q", test, got)
		}
		if base == "" {
			continue
		}
		form := url.Values{}
		params["path"] = dir
		for name, value := range params {
			form.Set(name, value)
		}
		request, _ := http.NewRequest("POST", base+"api.php", strings.NewReader(form.Encode()))
		request.Header.Set("Content-Type", "application/x-www-form-urlencoded")
		request.Header.Set("X-Commander", "1")
		response, err := http.DefaultClient.Do(request)
		must(t, err)
		text := new(strings.Builder)
		_, err = bufio.NewReader(response.Body).WriteTo(text)
		response.Body.Close()
		must(t, err)
		if got := foundNames(t, text.String(), dir); got != test.want {
			t.Errorf("server: %+v found %q", test, got)
		}
	}
}
