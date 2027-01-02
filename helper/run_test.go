package main

import (
	"bufio"
	"context"
	"encoding/base64"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"net/url"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"strings"
	"testing"
	"time"
)

type chunkReader struct{ parts []string }

func (c *chunkReader) Read(p []byte) (int, error) {
	if len(c.parts) == 0 {
		return 0, io.EOF
	}
	count := copy(p, c.parts[0])
	if c.parts[0] = c.parts[0][count:]; c.parts[0] == "" {
		c.parts = c.parts[1:]
	}
	return count, nil
}

// Az ablak nélküli cmd kimenete, bájtonként érkezve is: a készenléti jel eltűnik, a mappa megvan.
func TestCmdOutput(t *testing.T) {
	mark := func(folder string) string { return folderMark + folder + folderEnd + folder + ">" }
	legacy := func(data []byte) []byte { return []byte(strings.ReplaceAll(string(data), "\xe1", "á")) }
	for name, test := range map[string]struct{ from, want, folder string }{
		"plain":         {"szia\r\n\r\n" + mark(`C:\x`), "szia\r\n", `C:\x`},
		"unix lines":    {"a\nb\n\r\n" + mark(`C:\x`), "a\r\nb\r\n", `C:\x`},
		"old codepage":  {"al\xe1rt\r\nőr\r\n\r\n" + mark(`C:\ű`), "alárt\r\nőr\r\n", `C:\ű`},
		"echoing batch": {"\r\n" + mark(`C:\x`) + "echo 1 \r\n1\r\n\r\n" + mark(`D:\y z`), "\r\n" + `C:\x>echo 1 ` + "\r\n1\r\n", `D:\y z`},
		"exit":          {"vége\r\n", "vége\r\n", ""},
		"colors":        {"\x1b[31mpiros\x1b[0m\r\n\r\n" + mark(`C:\x`), "\x1b[31mpiros\x1b[0m\r\n", `C:\x`},
	} {
		for _, size := range []int{1, 2, 7, 10000} {
			parts := []string{}
			for rest := test.from; rest != ""; {
				count := min(size, len(rest))
				parts = append(parts, rest[:count])
				rest = rest[count:]
			}
			output := &cmdOutput{from: &chunkReader{parts}, decode: legacy}
			data, err := io.ReadAll(output)
			got := strings.TrimSuffix(string(data), "\r\n")
			if err != nil || output.folder != test.folder || strings.TrimSuffix(got, "\r\n") != strings.TrimSuffix(test.want, "\r\n") {
				t.Errorf("%s in %d: %q, folder %q, %v", name, size, data, output.folder, err)
			}
		}
	}
}

const pageOrigin, pageToken = "https://commander.example", "titkos-kulcs"

func startHelper(t *testing.T, allowed bool) *httptest.Server {
	t.Helper()
	oldState, oldPath, oldPort := state, settingsPath, port
	settingsPath = filepath.Join(t.TempDir(), "helper.json")
	state = settings{Pairings: []pairing{{Origin: pageOrigin, TokenHash: hashToken(pageToken)}}, CommandsOff: !allowed}
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if !authorized(r) {
			writeJSON(w, http.StatusUnauthorized, map[string]string{"error": "no"})
			return
		}
		handleAPI(w, r)
	}))
	t.Cleanup(func() {
		server.Close()
		state, settingsPath, port = oldState, oldPath, oldPort
	})
	return server
}

func post(ctx context.Context, t *testing.T, server *httptest.Server, params map[string]string) *http.Response {
	t.Helper()
	form := url.Values{}
	for name, value := range params {
		form.Set(name, value)
	}
	request, _ := http.NewRequestWithContext(ctx, "POST", server.URL+"/api", strings.NewReader(form.Encode()))
	request.Header.Set("Content-Type", "application/x-www-form-urlencoded")
	request.Header.Set("Origin", pageOrigin)
	request.Header.Set("Authorization", "Bearer "+pageToken)
	response, err := http.DefaultClient.Do(request)
	if err != nil {
		t.Fatal(err)
	}
	return response
}

type ran struct {
	out, cwd string
	took     time.Duration
}

func runIn(t *testing.T, server *httptest.Server, folder, command string, started func(pid string)) ran {
	t.Helper()
	begin := time.Now()
	response := post(context.Background(), t, server, map[string]string{"action": "run", "path": localFiles{}.client(folder), "command": command, "cols": "80", "rows": "25"})
	defer response.Body.Close()
	if response.StatusCode != 200 {
		data, _ := io.ReadAll(response.Body)
		t.Fatalf("%s: %d %s", command, response.StatusCode, data)
	}
	result := ran{}
	lines := bufio.NewScanner(response.Body)
	lines.Buffer(nil, 1<<20)
	for lines.Scan() {
		message := struct {
			Pid      json.Number
			Out, Cwd string
		}{}
		if err := json.Unmarshal(lines.Bytes(), &message); err != nil {
			t.Fatal(err)
		}
		data, _ := base64.StdEncoding.DecodeString(message.Out)
		result.out += string(data)
		result.cwd = message.Cwd
		if message.Pid != "" && started != nil {
			go started(message.Pid.String())
		}
	}
	result.took = time.Since(begin)
	return result
}

// Ha itt, a gépen megtiltották, a böngészőből nem engedhető vissza.
func TestWindowsAndLinuxCommandsCanBeTurnedOff(t *testing.T) {
	server := startHelper(t, false)
	folder := t.TempDir()
	for _, action := range []string{"run", "open"} {
		response := post(context.Background(), t, server, map[string]string{"action": action, "path": localFiles{}.client(folder), "command": "echo 1", "commands": "on"})
		data, _ := io.ReadAll(response.Body)
		response.Body.Close()
		if response.StatusCode != 400 || !strings.Contains(string(data), commandsOff) {
			t.Fatalf("%s: %d %s", action, response.StatusCode, data)
		}
	}
	if commandsAllowed() || !allowCommands(true) || !commandsAllowed() {
		t.Fatal("the switch doesn't work")
	}
	for _, on := range []bool{false, true} {
		allowCommands(on)
		state = settings{}
		loadSettings()
		if len(state.Pairings) != 1 || commandsAllowed() != on {
			t.Fatalf("saved: %+v", state)
		}
	}
}

// A 0.35.0 előtti beállításokban párosításonként állt, és alapból tilos volt: azokkal is futtathat.
func TestCommandsWithOlderSettings(t *testing.T) {
	startHelper(t, false)
	for _, old := range []string{"", `, "commands": true`} {
		data := `{"pairings": [{"origin": "` + pageOrigin + `", "tokenHash": "x", "created": "2026-12-30T10:00:00Z"` + old + `}]}`
		if err := os.WriteFile(settingsPath, []byte(data), 0o600); err != nil {
			t.Fatal(err)
		}
		state = settings{}
		loadSettings()
		if len(state.Pairings) != 1 || !commandsAllowed() {
			t.Fatalf("%s: %+v", old, state)
		}
	}
}

func TestWindowsAndLinuxCommands(t *testing.T) {
	if runtime.GOOS != "windows" && runtime.GOOS != "linux" {
		t.Skip()
	}
	server := startHelper(t, true)
	folder, err := filepath.EvalSymlinks(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	sub := filepath.Join(folder, "Árvíz tűrő")
	if err := os.Mkdir(sub, 0o700); err != nil {
		t.Fatal(err)
	}
	windowsOr := func(windows, other string) string {
		if runtime.GOOS == "windows" {
			return windows
		}
		return other
	}
	got := runIn(t, server, folder, `cd "Árvíz tűrő" && echo őrült`, nil)
	if strings.TrimSpace(got.out) != "őrült" || got.cwd != (localFiles{}).client(sub) {
		t.Fatalf("cd: %+v", got)
	}
	got = runIn(t, server, sub, windowsOr("dir /b ..", "ls -1 ..|cat"), nil)
	if strings.TrimSpace(got.out) != "Árvíz tűrő" || got.cwd != (localFiles{}).client(sub) {
		t.Fatalf("list: %+v", got)
	}
	got = runIn(t, server, folder, windowsOr("nincsilyenparancs", "nincsilyenparancs"), nil)
	if !strings.Contains(got.out, "nincsilyenparancs") {
		t.Fatalf("unknown command: %+v", got)
	}
	got = runIn(t, server, folder, windowsOr(`for /l %i in (1,1,3) do @echo "sor %i"`, `for i in 1 2 3; do echo "\"sor $i\""; done`), nil)
	if strings.TrimSpace(got.out) != "\"sor 1\"\r\n\"sor 2\"\r\n\"sor 3\"" {
		t.Fatalf("loop: %+v", got)
	}
	if runtime.GOOS == "windows" {
		for command, want := range map[string]string{
			`echo %OS%&echo "a & b" ^& (c) 100% !x!`: "Windows_NT\r\n\"a & b\" & (c) 100% !x!",
			`set "X=1 & 2" & cmd /v:on /c echo !X!`:  "1 & 2",
			`echo %OS:NT=xx%`:                        "Windows_xx",
			`echo "félbehagyott idézőjel`:            `"félbehagyott idézőjel`,
			`exit`:                                   "",
		} {
			if got := runIn(t, server, folder, command, nil); strings.TrimSpace(got.out) != want {
				t.Errorf("%s: %q", command, got.out)
			}
		}
		go func() { // ha mégis megvárná, ne álljon itt az egész próba
			time.Sleep(15 * time.Second)
			_ = exec.Command("taskkill", "/f", "/im", "notepad.exe").Run()
		}()
		if got := runIn(t, server, folder, "notepad", nil); got.took > 8*time.Second { // a grafikus programot nem várja meg
			t.Errorf("window program: %v", got.took)
		}
		_ = exec.Command("taskkill", "/f", "/im", "notepad.exe").Run()
	}
	// Leállítás: a gyerekfolyamat is megáll.
	got = runIn(t, server, folder, windowsOr("ping -n 60 127.0.0.1", "sleep 60"), func(pid string) {
		time.Sleep(700 * time.Millisecond)
		post(context.Background(), t, server, map[string]string{"action": "stop", "path": localFiles{}.client(folder), "pid": "1"}).Body.Close() // idegen folyamat nem állítható le
		post(context.Background(), t, server, map[string]string{"action": "stop", "path": localFiles{}.client(folder), "pid": pid}).Body.Close()
	})
	if got.took > 10*time.Second || got.took < 500*time.Millisecond {
		t.Fatalf("stop: %v", got.took)
	}
	// Egy háttérben maradt program nem tartja fel, és tovább fut.
	mark := filepath.Join(folder, "kesz.txt")
	got = runIn(t, server, folder, windowsOr(`start /b cmd /c "ping -n 5 127.0.0.1 >nul & echo 1 > kesz.txt"`, "(sleep 4; echo 1 > kesz.txt) &"), nil)
	if got.took > 3500*time.Millisecond {
		t.Fatalf("background: %v", got.took)
	}
	for wait := 0; ; wait++ {
		if _, err := os.Stat(mark); err == nil {
			break
		} else if wait > 100 {
			t.Fatal("the background program was stopped")
		}
		time.Sleep(100 * time.Millisecond)
	}
	// A lap bezárása leállítja, ami még fut.
	ctx, cancel := context.WithCancel(context.Background())
	response := post(ctx, t, server, map[string]string{"action": "run", "path": localFiles{}.client(folder), "command": windowsOr("ping -n 60 127.0.0.1 & echo 1 > zarva.txt", "sleep 60; echo 1 > zarva.txt")})
	_, _ = response.Body.Read(make([]byte, 10))
	cancel()
	response.Body.Close()
	for wait := 0; ; wait++ {
		jobsLock.Lock()
		count := len(jobs)
		jobsLock.Unlock()
		if count == 0 {
			break
		} else if wait > 50 {
			t.Fatal("still running after the page was closed")
		}
		time.Sleep(100 * time.Millisecond)
	}
	if response := post(context.Background(), t, server, map[string]string{"action": "run", "path": "pc:/nincs-ilyen-mappa", "command": "echo 1"}); response.StatusCode != 400 {
		t.Fatal("missing directory", response.StatusCode)
	}
}
