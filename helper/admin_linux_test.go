package main

import (
	"bufio"
	"context"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"net/url"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"syscall"
	"testing"
	"time"
)

// fakePkexec: jelszó helyett azonnal engedélyez. Hamis, ha csak egy névtér rendszergazdája lesz belőle, aki a saját fájljainkat eléri
// ugyan, de másét nem adhat; a CI-n és a konténerben valódi.
func fakePkexec(t *testing.T) (real bool) {
	t.Helper()
	if os.Getuid() == 0 {
		t.Skip("needs an unprivileged user")
	}
	if os.Getenv("ADMIN_TEST") == "pkexec" { // igazi polkit, amelyik nem kérdez
		return true
	}
	line := `exec unshare -r "$@"`
	if os.Getenv("CI") != "" && exec.Command("sudo", "-n", "true").Run() == nil {
		line, real = `exec sudo -n PKEXEC_UID=$(id -u) "$@"`, true
	} else if exec.Command("unshare", "-r", "true").Run() != nil {
		t.Skip("there is no way to get more rights here")
	}
	folder := t.TempDir()
	script := "#!/bin/sh\n[ \"$1\" = --disable-internal-agent ] && shift\n[ \"$FAKE_PKEXEC\" = wait ] && exec sleep 47\nif [ -n \"$FAKE_PKEXEC\" ]; then echo \"$FAKE_PKEXEC\" >&2; exit \"$FAKE_PKEXEC_EXIT\"; fi\n" + line + "\n"
	if err := os.WriteFile(filepath.Join(folder, pkexec), []byte(script), 0o755); err != nil {
		t.Fatal(err)
	}
	t.Setenv("PATH", folder+":"+os.Getenv("PATH"))
	return real
}

type adminPage struct {
	t      *testing.T
	server *httptest.Server
	token  string
}

func startAdminPage(t *testing.T) adminPage {
	t.Cleanup(func() {
		for _, p := range permits {
			p.close()
		}
	})
	return adminPage{t, startHelper(t, false), pageToken}
}

func (p adminPage) send(ctx context.Context, params map[string]string, body string) *http.Response {
	p.t.Helper()
	form := url.Values{}
	for name, value := range params {
		form.Set(name, value)
	}
	address, kind, content := p.server.URL+"/api", "application/x-www-form-urlencoded", form.Encode()
	if params["action"] == "save" || params["action"] == "upload" {
		address, kind, content = address+"?"+form.Encode(), "application/octet-stream", body
	}
	request, _ := http.NewRequestWithContext(ctx, "POST", address, strings.NewReader(content))
	request.Header.Set("Content-Type", kind)
	request.Header.Set("Origin", pageOrigin)
	request.Header.Set("Authorization", "Bearer "+p.token)
	response, err := http.DefaultClient.Do(request)
	if err != nil {
		p.t.Fatal(err)
	}
	return response
}

// ask: a válasz, vagy a hosszú művelet utolsó üzenete.
func (p adminPage) ask(params map[string]string, body ...string) map[string]any {
	p.t.Helper()
	response := p.send(context.Background(), params, strings.Join(body, ""))
	defer response.Body.Close()
	data, _ := io.ReadAll(response.Body)
	lines := strings.Split(strings.TrimSpace(string(data)), "\n")
	answer := map[string]any{}
	if err := json.Unmarshal([]byte(lines[len(lines)-1]), &answer); err != nil {
		p.t.Fatalf("%v: %s", params, data)
	}
	return answer
}

func (p adminPage) permit(kind string) string {
	p.t.Helper()
	answer := p.ask(map[string]string{"action": "permit", "for": kind})
	id, _ := answer["permit"].(string)
	if id == "" {
		p.t.Fatalf("no permit: %v", answer)
	}
	return id
}

func items(list ...entry) string {
	data, _ := json.Marshal(list)
	return string(data)
}

func owner(t *testing.T, path string) int {
	t.Helper()
	info, err := os.Lstat(path)
	if err != nil {
		t.Fatal(err)
	}
	return int(info.Sys().(*syscall.Stat_t).Uid)
}

func TestAdministrator(t *testing.T) {
	real := fakePkexec(t)
	p := startAdminPage(t)
	folder := t.TempDir()
	closed, open := filepath.Join(folder, "closed"), filepath.Join(folder, "open")
	client := localFiles{}.client
	in := func(name string) string { return filepath.Join(closed, name) }
	out := func(name string) string { return filepath.Join(open, name) }
	write := func(path, text string) {
		t.Helper()
		if err := os.WriteFile(path, []byte(text), 0o644); err != nil {
			t.Fatal(err)
		}
	}
	read := func(path, want string) {
		t.Helper()
		if data, err := os.ReadFile(path); err != nil || string(data) != want {
			t.Fatalf("%s: %q %v, not %q", path, data, err, want)
		}
	}
	gone := func(path string) {
		t.Helper()
		if _, err := os.Lstat(path); err == nil {
			t.Fatal(path + " is still there")
		}
	}
	_ = os.Mkdir(closed, 0o700)
	_ = os.Mkdir(open, 0o700)
	for _, name := range []string{"a.txt", "b.txt", "c.txt", "d.txt"} {
		write(in(name), "old "+name)
		_ = os.Chmod(in(name), 0o444) // különben helyben felül tudnánk írni
	}
	_ = os.Mkdir(in("sub"), 0o700)
	write(in("sub/deep.txt"), "deep")
	write(out("a.txt"), "new a.txt")
	write(out("n.sh"), "new")
	_ = os.Chmod(out("n.sh"), 0o755)
	lock := func() {
		_ = os.Chmod(in("sub"), 0o000)
		_ = os.Chmod(closed, 0o555)
	}
	lock()
	t.Cleanup(func() {
		_ = os.Chmod(closed, 0o700)
		_ = os.Chmod(in("sub"), 0o700)
	})

	// Mappa: előbb nem megy, engedéllyel igen.
	mkdir := map[string]string{"action": "mkdir", "path": client(closed), "name": "made/inside"}
	if answer := p.ask(mkdir); answer["error"] != "Permission denied" || answer["permit"] != true {
		t.Fatal(answer)
	}
	mkdir["permit"] = p.permit("mkdir")
	if answer := p.ask(mkdir); answer["path"] != client(in("made/inside")) {
		t.Fatal(answer)
	}
	if info, err := os.Stat(in("made/inside")); err != nil || !info.IsDir() || owner(t, in("made/inside")) != os.Getuid() {
		t.Fatal(err, "the new directory isn't ours")
	}
	// Ez az engedély másra nem jó, más nem használhatja, és a végén elveszik.
	if answer := p.ask(map[string]string{"action": "delete", "data": items(entry{From: client(in("a.txt"))}), "permit": mkdir["permit"]}); answer["error"] != "The permission of the administrator isn't for this" {
		t.Fatal(answer)
	}
	state.Pairings = append(state.Pairings, pairing{Origin: pageOrigin, TokenHash: hashToken("another")})
	if answer := (adminPage{t, p.server, "another"}).ask(mkdir); answer["error"] != errPermitOver.message {
		t.Fatal(answer)
	}
	p.ask(map[string]string{"action": "permitend", "permit": mkdir["permit"]})
	if answer := p.ask(mkdir); answer["error"] != errPermitOver.message || answer["permit"] != true {
		t.Fatal(answer)
	}

	// Másolás: a kérdés és a folytatás ugyanazzal az engedéllyel megy.
	both := []entry{{From: client(out("a.txt")), To: client(in("a.txt"))}, {From: client(out("n.sh")), To: client(in("n.sh"))}}
	copying := map[string]string{"action": "copy", "data": items(both...), "mode": "overwrite"}
	if answer := p.ask(copying); answer["stop"] != 0.0 || answer["permit"] != true {
		t.Fatal(answer)
	}
	copying["permit"], copying["mode"] = p.permit("copy"), "ask"
	if answer := p.ask(copying); answer["exists"] != true {
		t.Fatal(answer)
	}
	copying["first"] = "overwrite"
	if answer := p.ask(copying); answer["done"] != true {
		t.Fatal(answer)
	}
	read(in("a.txt"), "new a.txt")
	if info, err := os.Stat(in("n.sh")); err != nil || info.Mode().Perm() != 0o755 || owner(t, in("n.sh")) != os.Getuid() {
		t.Fatal(err, info)
	}
	// Ahogy a böngésző küldi, ha a fájl a szerverről jön.
	upload := map[string]string{"action": "upload", "path": client(in("up/u.txt")), "token": "0123456789abcdef", "offset": "0", "mode": "new", "last": "1", "permit": copying["permit"]}
	if answer := p.ask(map[string]string{"action": "mkdirs", "path": client(in("up")), "permit": copying["permit"]}); answer["path"] != client(in("up")) {
		t.Fatal(answer)
	}
	if answer := p.ask(upload, "sent"); answer["size"] != 4.0 {
		t.Fatal(answer)
	}
	read(in("up/u.txt"), "sent")
	// Hálózatra a rendszergazda sem megy.
	if answer := p.ask(map[string]string{"action": "copy", "data": items(entry{From: "net:work/a", To: client(in("x"))}), "permit": copying["permit"]}); answer["done"] == true || answer["error"] == nil {
		t.Fatal(answer)
	}

	// Áthelyezés: ha a másolat elkészült, de az eredetit nem lehet törölni, csak a törlés marad hátra.
	moving := map[string]string{"action": "move", "data": items(entry{From: client(in("b.txt")), To: client(out("b.txt"))}), "mode": "append"}
	if answer := p.ask(moving); answer["permit"] != true || answer["copied"] != true {
		t.Fatal(answer)
	}
	read(out("b.txt"), "old b.txt")
	moving["permit"], moving["first"] = p.permit("move"), "remove"
	if answer := p.ask(moving); answer["done"] != true {
		t.Fatal(answer)
	}
	gone(in("b.txt"))
	read(out("b.txt"), "old b.txt")

	// Törlés: a nem olvasható mappát a rendszergazda újra felméri.
	scan := map[string]string{"action": "scan", "path": client(closed), "data": `["sub"]`}
	if answer := p.ask(scan); answer["items"].([]any)[0].(map[string]any)["unread"] != true {
		t.Fatal(answer)
	}
	deleting := map[string]string{"action": "delete", "data": items(entry{From: client(in("sub")), Dir: true, Unread: true})}
	if answer := p.ask(deleting); answer["error"] != "Permission denied" || answer["permit"] != true {
		t.Fatal(answer)
	}
	deleting["permit"] = p.permit("delete")
	scan["permit"] = deleting["permit"]
	if answer := p.ask(scan); len(answer["items"].([]any)) != 2 {
		t.Fatal(answer)
	}
	deleting["data"] = items(entry{From: client(in("sub/deep.txt"))}, entry{From: client(in("sub")), Dir: true}, entry{From: client(in("c.txt"))})
	if answer := p.ask(deleting); answer["done"] != true {
		t.Fatal(answer)
	}
	gone(in("sub"))
	gone(in("c.txt"))

	// Ami nem a miénk, az a lomtárba nem mehet, de véglegesen törölhető.
	if answer := p.ask(map[string]string{"action": "trash", "data": items(entry{From: client(in("d.txt"))})}); answer["notrash"] != true {
		t.Fatal(answer)
	}

	// Mentés egy új fájlba, aztán egy olvashatatlanba.
	saving := map[string]string{"action": "save", "path": client(in("conf")), "force": "1"}
	if answer := p.ask(saving, "text"); answer["error"] != "Permission denied" || answer["permit"] != true {
		t.Fatal(answer)
	}
	saving["permit"] = p.permit("edit")
	if answer := p.ask(saving, "text"); answer["size"] != 4.0 {
		t.Fatal(answer)
	}
	read(in("conf"), "text")
	if left, _ := filepath.Glob(filepath.Join(closed, ".commander*")); len(left) > 0 {
		t.Fatal(left)
	}
	if real {
		realAdministrator(p, out(""), client)
	}
}

// realAdministrator: amihez valóban más felhasználó kell: kié lesz, ami a rendszer mappáiba kerül, és ami onnan jön.
func realAdministrator(p adminPage, open string, client func(string) string) {
	t := p.t
	system := "/opt/commander-test-" + randomHex(4)
	permit := p.permit("mkdir")
	if answer := p.ask(map[string]string{"action": "mkdir", "path": client("/opt"), "name": filepath.Base(system), "permit": permit}); answer["path"] != client(system) {
		t.Fatal(answer)
	}
	defer func() {
		id := p.permit("delete")
		scanned := p.send(context.Background(), map[string]string{"action": "scan", "path": client("/opt"), "data": `["` + filepath.Base(system) + `"]`, "permit": id}, "")
		var found struct{ Items []entry }
		_ = json.NewDecoder(scanned.Body).Decode(&found)
		scanned.Body.Close()
		for at := len(found.Items) - 1; at >= 0; at-- {
			p.ask(map[string]string{"action": "delete", "data": items(found.Items[at]), "permit": id})
		}
		if _, err := os.Stat(system); err == nil {
			t.Error(system + " is still there")
		}
	}()
	if owner(t, system) != 0 {
		t.Fatal("the directory isn't the administrator's")
	}
	there, here := filepath.Join(system, "a.txt"), filepath.Join(open, "a.txt")
	permit = p.permit("copy")
	if answer := p.ask(map[string]string{"action": "copy", "data": items(entry{From: client(here), To: client(there)}), "permit": permit}); answer["done"] != true || owner(t, there) != 0 {
		t.Fatal(answer, "or the copy isn't the administrator's")
	}
	back := filepath.Join(open, "back.txt")
	if answer := p.ask(map[string]string{"action": "copy", "data": items(entry{From: client(there), To: client(back)}), "permit": permit}); answer["done"] != true || owner(t, back) != os.Getuid() {
		t.Fatal(answer, "or the copy at home isn't ours")
	}
	chmod := map[string]string{"action": "attributes", "path": client(system), "data": `["a.txt"]`, "set": "0", "clear": "63"} // 077
	if answer := p.ask(chmod); answer["permit"] != true || len(answer["errors"].([]any)) != 1 {
		t.Fatal(answer)
	}
	chmod["permit"] = p.permit("attributes")
	if answer := p.ask(chmod); len(answer["errors"].([]any)) != 0 {
		t.Fatal(answer)
	}
	// Már csak a rendszergazda olvashatja; mentés után is az övé marad, ugyanazokkal a jogokkal.
	loading := map[string]string{"action": "load", "path": client(there)}
	if answer := p.ask(loading); answer["permit"] != true {
		t.Fatal(answer)
	}
	permit = p.permit("edit")
	if answer := p.ask(map[string]string{"action": "save", "path": client(there), "force": "1", "permit": permit}, "saved"); answer["size"] != 5.0 {
		t.Fatal(answer)
	}
	if info, err := os.Stat(there); err != nil || info.Mode().Perm() != 0o600 || owner(t, there) != 0 {
		t.Fatal(info, err)
	}
	loading["permit"] = permit
	response := p.send(context.Background(), loading, "")
	defer response.Body.Close()
	if data, _ := io.ReadAll(response.Body); string(data) != "saved" || response.Header.Get("X-File-Size") != "5" {
		t.Fatalf("%q %v", data, response.Header)
	}
}

// Megszakítva a másodpéldány eltakarítja a félkész fájlt, és kilép.
func TestAdministratorStops(t *testing.T) {
	fakePkexec(t)
	p := startAdminPage(t)
	folder := t.TempDir()
	closed, big := filepath.Join(folder, "closed"), filepath.Join(folder, "big")
	_ = os.Mkdir(closed, 0o500)
	file, _ := os.Create(big)
	_ = file.Truncate(8 << 30) // lyukas: nem foglal helyet, de az olvasása eltart egy darabig
	file.Close()
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	response := p.send(ctx, map[string]string{"action": "copy", "data": items(entry{From: toClient(big), To: toClient(filepath.Join(closed, "big"))}), "permit": p.permit("copy")}, "")
	defer response.Body.Close()
	lines := bufio.NewScanner(response.Body)
	for lines.Scan() && !strings.Contains(lines.Text(), `"bytes":4194304`) && !strings.Contains(lines.Text(), "stop") {
		if files, _ := os.ReadDir(closed); len(files) > 0 {
			break
		}
	}
	if files, _ := os.ReadDir(closed); len(files) != 1 {
		t.Fatal("the copy has not started", files, lines.Text())
	}
	cancel()
	for wait := 0; ; wait++ {
		files, _ := os.ReadDir(closed)
		permitsLock.Lock()
		count := len(permits)
		permitsLock.Unlock()
		if len(files) == 0 && count == 0 {
			return
		}
		if wait > 100 {
			t.Fatal("still there:", files, count)
		}
		time.Sleep(50 * time.Millisecond)
	}
}

func TestNoAdministrator(t *testing.T) {
	if os.Getenv("ADMIN_TEST") != "" {
		t.Skip("needs the fake one")
	}
	fakePkexec(t)
	p := startAdminPage(t)
	for _, test := range []struct{ text, exit, want string }{
		{"Error executing command as another user: Request dismissed", "126", errNoPermit.Error()},
		{"Error executing command as another user: Not authorized\n\nThis incident has been reported.", "127", errNoPermit.Error()},
		{"Error executing command as another user: No authentication agent found.", "127", "This desktop has no window that could ask for the password of an administrator"},
		{"Cannot run program: Input/output error", "127", "Can't work as administrator: Cannot run program: Input/output error"},
		{"something else", "1", "Can't work as administrator: something else"},
	} {
		t.Setenv("FAKE_PKEXEC", test.text)
		t.Setenv("FAKE_PKEXEC_EXIT", test.exit)
		if answer := p.ask(map[string]string{"action": "permit", "for": "copy"}); answer["error"] != test.want {
			t.Error(answer)
		}
	}
	if answer := p.ask(map[string]string{"action": "permit", "for": "run"}); answer["error"] == nil {
		t.Error("a command as administrator")
	}
	// Amíg a jelszóra vár, megszakítható.
	t.Setenv("FAKE_PKEXEC", "wait")
	ctx, cancel := context.WithTimeout(context.Background(), 300*time.Millisecond)
	defer cancel()
	form := strings.NewReader("action=permit&for=copy")
	request := httptest.NewRequestWithContext(ctx, "POST", "/api", form)
	request.Header.Set("Content-Type", "application/x-www-form-urlencoded")
	recorder := httptest.NewRecorder()
	handleAPI(recorder, request)
	if !strings.Contains(recorder.Body.String(), errNoPermit.Error()) || ctx.Err() == nil || exec.Command("pgrep", "-fx", "sleep 47").Run() == nil {
		t.Error("stopped while it was waiting:", recorder.Body.String())
	}
	t.Setenv("PATH", t.TempDir()) // ahol nincs polkit, ott fel sem ajánlja
	folder := filepath.Join(t.TempDir(), "closed")
	_ = os.Mkdir(folder, 0o500)
	if answer := p.ask(map[string]string{"action": "mkdir", "path": toClient(folder), "name": "x"}); answer["error"] != "Permission denied" || answer["permit"] != false {
		t.Error(answer)
	}
}
