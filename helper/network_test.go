package main

import (
	"bytes"
	"crypto/ed25519"
	"crypto/rand"
	"encoding/base64"
	"encoding/json"
	"encoding/pem"
	"net"
	"net/http/httptest"
	"net/url"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"strconv"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"github.com/pkg/sftp"
	"golang.org/x/crypto/ssh"
)

const testPassword = "árvíz&tűrő=1 %+"

// testServer: SSH-kiszolgáló; az SFTP-t az OpenSSH sftp-server programja adja, ha van, különben a Go-s.
type testServer struct {
	port      int
	native    string
	config    *ssh.ServerConfig
	lock      sync.Mutex
	conns     []net.Conn
	passwords atomic.Int32 // hány jelszó érkezett
}

func newKey(t *testing.T) (ed25519.PrivateKey, ssh.Signer) {
	_, key, err := ed25519.GenerateKey(rand.Reader)
	if err != nil {
		t.Fatal(err)
	}
	signer, _ := ssh.NewSignerFromKey(key)
	return key, signer
}

func (s *testServer) setHostKey(t *testing.T, allowed ssh.PublicKey) {
	_, host := newKey(t)
	config := &ssh.ServerConfig{
		PasswordCallback: func(meta ssh.ConnMetadata, password []byte) (*ssh.Permissions, error) {
			s.passwords.Add(1)
			if meta.User() == "anna" && string(password) == testPassword {
				return nil, nil
			}
			return nil, os.ErrPermission
		},
		PublicKeyCallback: func(_ ssh.ConnMetadata, key ssh.PublicKey) (*ssh.Permissions, error) {
			if allowed != nil && bytes.Equal(key.Marshal(), allowed.Marshal()) {
				return nil, nil
			}
			return nil, os.ErrPermission
		},
	}
	config.AddHostKey(host)
	s.lock.Lock()
	s.config = config
	s.lock.Unlock()
}

func startServer(t *testing.T, native string, allowed ssh.PublicKey) *testServer {
	listener, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { listener.Close() })
	s := &testServer{port: listener.Addr().(*net.TCPAddr).Port, native: native}
	s.setHostKey(t, allowed)
	go func() {
		for {
			conn, err := listener.Accept()
			if err != nil {
				return
			}
			go s.serve(conn)
		}
	}()
	return s
}

func (s *testServer) serve(raw net.Conn) {
	s.lock.Lock()
	config := s.config
	s.conns = append(s.conns, raw)
	s.lock.Unlock()
	_, channels, requests, err := ssh.NewServerConn(raw, config)
	if err != nil {
		return
	}
	go ssh.DiscardRequests(requests)
	for incoming := range channels {
		channel, requests, err := incoming.Accept()
		if err != nil {
			return
		}
		go func() {
			for request := range requests {
				ok := request.Type == "subsystem" && string(request.Payload[4:]) == "sftp"
				_ = request.Reply(ok, nil)
				if !ok {
					continue
				}
				if s.native != "" {
					command := exec.Command(s.native)
					command.Stdin, command.Stdout = channel, channel
					go func() { _ = command.Run(); channel.Close() }()
				} else if server, err := sftp.NewServer(channel); err == nil {
					go func() { _ = server.Serve(); channel.Close() }()
				}
			}
		}()
	}
}

func (s *testServer) cut() {
	s.lock.Lock()
	defer s.lock.Unlock()
	for _, conn := range s.conns {
		conn.Close()
	}
	s.conns = nil
}

// testPasswords: az archívumok jelszavai, amiket a Commander küldene.
var testPasswords map[string]string

// testOrigin: a Commander oldalának címe, ha számít.
var testOrigin string

func ask(t *testing.T, params map[string]string, body []byte) (int, []byte) {
	t.Helper()
	form := url.Values{}
	for name, value := range params {
		form.Set(name, value)
	}
	request := httptest.NewRequest("POST", "/api", strings.NewReader(form.Encode()))
	request.Header.Set("Content-Type", "application/x-www-form-urlencoded")
	if body != nil {
		request = httptest.NewRequest("POST", "/api?"+form.Encode(), bytes.NewReader(body))
		request.Header.Set("Content-Type", "application/octet-stream")
	}
	if len(testPasswords) > 0 {
		data, _ := json.Marshal(testPasswords)
		request.Header.Set(passwordHeader, base64.StdEncoding.EncodeToString(data))
	}
	if testOrigin != "" {
		request.Header.Set("Origin", testOrigin)
	}
	recorder := httptest.NewRecorder()
	handleAPI(recorder, request)
	return recorder.Code, recorder.Body.Bytes()
}

func call(t *testing.T, params map[string]string) map[string]any {
	t.Helper()
	code, data := ask(t, params, nil)
	if code != 200 {
		t.Fatalf("%v: %d %s", params, code, data)
	}
	result := map[string]any{}
	if err := json.Unmarshal(data, &result); err != nil {
		t.Fatalf("%v: %s", params, data)
	}
	return result
}

// work: scan és a hosszú művelet, mint a Commanderből; az utolsó üzenetet adja vissza.
func work(t *testing.T, action, base string, names []string, target, mode string) map[string]any {
	t.Helper()
	data, _ := json.Marshal(names)
	move := map[bool]string{true: "1"}[action == "move"]
	items := call(t, map[string]string{"action": "scan", "path": base, "data": string(data), "target": target, "move": move})["items"]
	list, _ := json.Marshal(items)
	code, answer := ask(t, map[string]string{"action": action, "data": string(list), "mode": mode}, nil)
	if code != 200 {
		t.Fatalf("%s: %d %s", action, code, answer)
	}
	lines := strings.Split(strings.TrimSpace(string(answer)), "\n")
	last := map[string]any{}
	_ = json.Unmarshal([]byte(lines[len(lines)-1]), &last)
	return last
}

func must(t *testing.T, err error) {
	t.Helper()
	if err != nil {
		t.Fatal(err)
	}
}

func expect(t *testing.T, path, content string) {
	t.Helper()
	data, err := os.ReadFile(path)
	if err != nil || string(data) != content {
		t.Fatalf("%s: %v, %d bytes instead of %d", path, err, len(data), len(content))
	}
}

func setup(t *testing.T) {
	settingsPath = filepath.Join(t.TempDir(), "helper.json")
	network, sessions = networkSettings{}, map[string]*session{}
	loadNetwork()
	t.Cleanup(func() {
		for name := range sessions {
			dropSession(name)
		}
	})
}

func addSite(t *testing.T, item site, old string) {
	t.Helper()
	data, _ := json.Marshal(item)
	call(t, map[string]string{"action": "sitesave", "data": string(data), "old": old})
}

func connect(t *testing.T, params map[string]string) map[string]any {
	t.Helper()
	params["action"], params["name"] = "connect", "work"
	return call(t, params)
}

func acceptKey(t *testing.T) {
	t.Helper()
	answer := connect(t, map[string]string{})
	if answer["needs"] != "hostkey" {
		t.Fatalf("no host key question: %v", answer)
	}
	connect(t, map[string]string{"accept": answer["hostKey"].(map[string]any)["fingerprint"].(string)})
}

func TestLogin(t *testing.T) {
	setup(t)
	server := startServer(t, "", nil)
	addSite(t, site{Name: "work", Host: "127.0.0.1", Port: server.port, User: "anna"}, "")

	if code, data := ask(t, map[string]string{"action": "list", "path": "net:work/"}, nil); code != 428 || !strings.Contains(string(data), `"login":"work"`) {
		t.Fatalf("not asked to log in: %d %s", code, data)
	}
	// Ismeretlen kulcsnál a jelszó nem mehet el.
	answer := connect(t, map[string]string{"password": testPassword})
	if answer["needs"] != "hostkey" || server.passwords.Load() != 0 {
		t.Fatalf("password sent before the host key was accepted: %v", answer)
	}
	if answer := connect(t, map[string]string{"accept": "SHA256:other", "password": testPassword}); answer["needs"] != "hostkey" {
		t.Fatalf("another fingerprint was accepted: %v", answer)
	}
	fingerprint := answer["hostKey"].(map[string]any)["fingerprint"].(string)
	if answer := connect(t, map[string]string{"accept": fingerprint, "password": "wrong"}); answer["needs"] != "password" || answer["message"] != "Wrong user name or password" {
		t.Fatalf("wrong password: %v", answer)
	}
	// Elutasítás után magától nem próbálkozik (a kiszolgáló letilthatná a címet).
	before := server.passwords.Load()
	for range 3 {
		if code, _ := ask(t, map[string]string{"action": "list", "path": "net:work/"}, nil); code != 428 {
			t.Fatal(code)
		}
	}
	if server.passwords.Load() != before {
		t.Fatal("retried a rejected password")
	}
	if answer := connect(t, map[string]string{"password": testPassword}); answer["connected"] != true {
		t.Fatalf("can't connect: %v", answer)
	}
	stored, _ := os.ReadFile(networkPath())
	if strings.Contains(string(stored), `"password"`) {
		t.Fatal("the password was saved without asking")
	}

	// Szakadás után a megadott jelszóval újracsatlakozik.
	server.cut()
	for s, until := sessions["work"], time.Now().Add(10*time.Second); s.alive() && time.Now().Before(until); { // terhelt gépen lassabban veszi észre
		time.Sleep(10 * time.Millisecond)
	}
	call(t, map[string]string{"action": "list", "path": "net:work/"})

	// Mentett jelszóval a program újraindítása után is.
	connect(t, map[string]string{"password": testPassword, "save": "1"})
	dropSession("work")
	network = networkSettings{}
	loadNetwork()
	call(t, map[string]string{"action": "list", "path": "net:work/"})
	if _, data := ask(t, map[string]string{"action": "sites"}, nil); strings.Contains(string(data), protected(t)) || !strings.Contains(string(data), `"saved":true`) {
		t.Fatalf("site list: %s", data)
	}

	// Megváltozott kulcs: figyelmeztetés, jelszó nem megy el.
	server.setHostKey(t, nil)
	dropSession("work")
	before = server.passwords.Load()
	if code, _ := ask(t, map[string]string{"action": "list", "path": "net:work/"}, nil); code != 428 {
		t.Fatal("connected to a server with another key")
	}
	answer = connect(t, map[string]string{})
	if answer["needs"] != "hostkey" || answer["hostKey"].(map[string]any)["changed"] != true || answer["hostKey"].(map[string]any)["known"] != fingerprint {
		t.Fatalf("changed key: %v", answer)
	}
	if server.passwords.Load() != before {
		t.Fatal("password sent to a server with a changed key")
	}

	// Másik gépre átírva a mentett jelszó nem mehet oda.
	addSite(t, site{Name: "work", Host: "localhost", Port: server.port, User: "anna"}, "work")
	if network.Sites[0].Password != "" {
		t.Fatal("the saved password was kept for another server")
	}
	call(t, map[string]string{"action": "siteremove", "name": "work"})
	if code, _ := ask(t, map[string]string{"action": "list", "path": "net:work/"}, nil); code != 400 {
		t.Fatal(code)
	}
}

func protected(t *testing.T) string {
	value, err := protect(testPassword)
	must(t, err)
	return value
}

func TestKeyFile(t *testing.T) {
	setup(t)
	key, signer := newKey(t)
	server := startServer(t, "", signer.PublicKey())
	block, err := ssh.MarshalPrivateKeyWithPassphrase(key, "", []byte("jelmondat"))
	must(t, err)
	file := filepath.Join(t.TempDir(), "id")
	must(t, os.WriteFile(file, pem.EncodeToMemory(block), 0o600))
	addSite(t, site{Name: "work", Host: "127.0.0.1", Port: server.port, User: "anna", Key: file}, "")
	if answer := connect(t, map[string]string{}); answer["needs"] != "passphrase" {
		t.Fatalf("%v", answer)
	}
	if answer := connect(t, map[string]string{"passphrase": "rossz"}); answer["message"] != "Wrong passphrase" {
		t.Fatalf("%v", answer)
	}
	answer := connect(t, map[string]string{"passphrase": "jelmondat"})
	if answer["needs"] != "hostkey" {
		t.Fatalf("%v", answer)
	}
	fingerprint := answer["hostKey"].(map[string]any)["fingerprint"].(string)
	if answer := connect(t, map[string]string{"accept": fingerprint, "passphrase": "jelmondat"}); answer["connected"] != true {
		t.Fatalf("%v", answer)
	}
}

func TestFiles(t *testing.T) {
	if runtime.GOOS == "windows" {
		t.Skip("the test server's paths are Unix paths")
	}
	servers := map[string]string{"go": ""}
	for _, candidate := range []string{"/usr/libexec/openssh/sftp-server", "/usr/lib/openssh/sftp-server"} {
		if _, err := os.Stat(candidate); err == nil {
			servers["openssh"] = candidate
		}
	}
	for name, native := range servers {
		t.Run(name, func(t *testing.T) { testFiles(t, native) })
	}
}

func testFiles(t *testing.T, native string) {
	setup(t)
	server := startServer(t, native, nil)
	root := t.TempDir()
	addSite(t, site{Name: "work", Host: "127.0.0.1", Port: server.port, User: "anna", Path: root}, "")
	acceptKey(t)
	answer := connect(t, map[string]string{"password": testPassword})
	base := "net:work" + root
	if answer["path"] != base {
		t.Fatalf("start directory: %v", answer)
	}

	big := make([]byte, 9<<20+123)
	_, _ = rand.Read(big)
	stamp := time.Unix(1600000000, 0)
	must(t, os.MkdirAll(filepath.Join(root, "a/árvíz/üres"), 0o755))
	must(t, os.WriteFile(filepath.Join(root, "a/árvíz/tűrő fúró.bin"), big, 0o640))
	must(t, os.Chtimes(filepath.Join(root, "a/árvíz/tűrő fúró.bin"), stamp, stamp))
	must(t, os.WriteFile(filepath.Join(root, "a/run.sh"), []byte("#!/bin/sh\n"), 0o755))
	must(t, os.Symlink("árvíz", filepath.Join(root, "a/link")))
	must(t, os.Symlink("missing", filepath.Join(root, "a/broken")))

	items := map[string]map[string]any{}
	for _, item := range call(t, map[string]string{"action": "list", "path": base + "/a"})["items"].([]any) {
		items[item.(map[string]any)["name"].(string)] = item.(map[string]any)
	}
	if len(items) != 5 || items["link"]["dir"] != true || items["broken"]["dir"] != false || items[".."] == nil || items["run.sh"]["mode"] != float64(0o755) {
		t.Fatalf("list: %v", items)
	}
	if local := call(t, map[string]string{"action": "list", "path": toClient(root) + "/a"})["items"].([]any); runtime.GOOS != "windows" {
		if owner := local[0].(map[string]any)["owner"]; owner == nil || items[".."]["owner"] != owner {
			t.Fatalf("owner: %v, over SFTP %v", owner, items[".."]["owner"])
		}
	}
	for _, item := range call(t, map[string]string{"action": "list", "path": "net:work/"})["items"].([]any) {
		if item.(map[string]any)["name"] == ".." {
			t.Fatal("the root has a parent")
		}
	}

	// Másolás a kiszolgálón belül: tartalom, idő, jogok, linkek.
	if last := work(t, "copy", base, []string{"a"}, base+"/b", "ask"); last["done"] != true {
		t.Fatalf("copy: %v", last)
	}
	expect(t, filepath.Join(root, "b/árvíz/tűrő fúró.bin"), string(big))
	info, _ := os.Stat(filepath.Join(root, "b/árvíz/tűrő fúró.bin"))
	if !info.ModTime().Equal(stamp) || info.Mode().Perm() != 0o640 {
		t.Fatalf("time or mode: %v %v", info.ModTime(), info.Mode())
	}
	if link, _ := os.Readlink(filepath.Join(root, "b/link")); link != "árvíz" {
		t.Fatal("link: " + link)
	}
	// Rákérdezés, felülírás, hozzáfűzés, önmagára.
	if last := work(t, "copy", base+"/a", []string{"run.sh"}, base+"/b/", "ask"); last["exists"] != true {
		t.Fatalf("exists: %v", last)
	}
	if last := work(t, "copy", base+"/a", []string{"run.sh"}, base+"/b/", "overwrite"); last["done"] != true {
		t.Fatalf("overwrite: %v", last)
	}
	if last := work(t, "copy", base+"/a/árvíz", []string{"tűrő fúró.bin"}, base+"/b/run.sh", "append"); last["done"] != true {
		t.Fatalf("append: %v", last)
	}
	expect(t, filepath.Join(root, "b/run.sh"), "#!/bin/sh\n"+string(big))
	if last := work(t, "copy", base+"/a/link", []string{"tűrő fúró.bin"}, base+"/a/tukor", "ask"); last["done"] != true {
		t.Fatalf("copy through a link: %v", last)
	}
	for _, target := range []string{base + "/a", base + "/a/x"} {
		if code, _ := ask(t, map[string]string{"action": "scan", "path": base, "data": `["a"]`, "target": target}, nil); code != 400 {
			t.Fatal("copied into itself: " + target)
		}
	}
	// Áthelyezés egyben, és meglévő mappába olvasztva.
	if last := work(t, "move", base, []string{"b"}, base+"/c", "ask"); last["done"] != true {
		t.Fatalf("move: %v", last)
	}
	must(t, os.MkdirAll(filepath.Join(root, "d/a"), 0o755))
	if last := work(t, "move", base, []string{"a"}, base+"/d/", "ask"); last["done"] != true {
		t.Fatalf("merge: %v", last)
	}
	if _, err := os.Stat(filepath.Join(root, "a")); err == nil {
		t.Fatal("the moved directory is still there")
	}
	expect(t, filepath.Join(root, "d/a/árvíz/tűrő fúró.bin"), string(big))
	if last := work(t, "delete", base, []string{"c"}, "", ""); last["stop"] == nil && last["done"] != true {
		t.Fatalf("delete: %v", last)
	}

	// Feltöltés darabokban egy meglévő fájl helyére: a jogai maradnak; letöltés.
	must(t, os.WriteFile(filepath.Join(root, "up"), []byte("old"), 0o755))
	token := "0123456789abcdef"
	for offset := 0; offset < len(big); offset += 4 << 20 {
		end := min(len(big), offset+4<<20)
		last := map[bool]string{true: "1"}[end == len(big)]
		if code, data := ask(t, map[string]string{"action": "upload", "path": base + "/up", "token": token, "offset": strconv.Itoa(offset), "last": last, "time": "1600000000", "mode": "new"}, big[offset:end]); code != 200 {
			t.Fatalf("upload: %s", data)
		}
	}
	expect(t, filepath.Join(root, "up"), string(big))
	if info, _ := os.Stat(filepath.Join(root, "up")); info.Mode().Perm() != 0o755 || !info.ModTime().Equal(stamp) {
		t.Fatalf("uploaded: %v", info)
	}
	if _, data := ask(t, map[string]string{"action": "download", "path": base + "/up"}, nil); !bytes.Equal(data, big) {
		t.Fatal("download differs")
	}
	goesOn(t, base, root, 0)
	if _, data := ask(t, map[string]string{"action": "read", "path": base + "/up", "offset": "5000000", "length": "1000"}, nil); !bytes.Equal(data, big[5000000:5001000]) {
		t.Fatal("read differs")
	}
	// Szerkesztő, keresés, méret, jogok, mappakészítés.
	if code, data := ask(t, map[string]string{"action": "save", "path": base + "/note.txt", "force": "1"}, []byte("Árvíz KERESETT szöveg")); code != 200 {
		t.Fatalf("save: %s", data)
	}
	if code, data := ask(t, map[string]string{"action": "save", "path": base + "/note.txt", "time": "1", "size": "1"}, []byte("x")); code != 200 || !strings.Contains(string(data), `"changed":true`) {
		t.Fatalf("save over a changed file: %s", data)
	}
	sameTree(t, base)
	_, found := ask(t, map[string]string{"action": "findfiles", "path": base, "mask": "*.txt", "text": "a2VyZXNldHQ="}, nil)
	if !strings.Contains(string(found), base+"/note.txt") {
		t.Fatalf("find: %s", found)
	}
	list, _ := json.Marshal([]string{base})
	if _, sizes := ask(t, map[string]string{"action": "sizes", "data": string(list)}, nil); !strings.Contains(string(sizes), `"done":true`) {
		t.Fatalf("sizes: %s", sizes)
	}
	call(t, map[string]string{"action": "attributes", "path": base, "data": `["note.txt"]`, "set": "0", "clear": strconv.Itoa(0o077), "time": "1600000000"})
	if info, _ := os.Stat(filepath.Join(root, "note.txt")); info.Mode().Perm()&0o077 != 0 || !info.ModTime().Equal(stamp) {
		t.Fatalf("attributes: %v", info)
	}
	call(t, map[string]string{"action": "mkdir", "path": base, "name": "új/mappa"})
	call(t, map[string]string{"action": "info", "path": base})
	if stat := call(t, map[string]string{"action": "stat", "path": base + "/új/mappa"}); stat["dir"] != true {
		t.Fatalf("mkdir: %v", stat)
	}
	if code, _ := ask(t, map[string]string{"action": "copy", "data": `[{"from":"` + base + `/up","to":"pc:` + root + `/x"}]`}, nil); code == 200 {
		if _, err := os.Stat(filepath.Join(root, "x")); err == nil {
			t.Fatal("a copy between computers must not run here")
		}
	}
	leftovers, _ := filepath.Glob(filepath.Join(root, "*", ".commander-*"))
	more, _ := filepath.Glob(filepath.Join(root, ".commander-*"))
	if len(leftovers)+len(more) > 0 {
		t.Fatalf("temporary files left: %v %v", leftovers, more)
	}
}

// TestLocal: a gép saját fájljai ugyanazon a rétegen, mint eddig.
func TestLocal(t *testing.T) {
	setup(t)
	root := t.TempDir()
	must(t, os.MkdirAll(filepath.Join(root, "a", "b"), 0o755))
	must(t, os.WriteFile(filepath.Join(root, "a", "b", "é.txt"), []byte("egy"), 0o644))
	base := toClient(root)
	if last := work(t, "copy", base, []string{"a"}, base+"/c", "ask"); last["done"] != true {
		t.Fatalf("copy: %v", last)
	}
	expect(t, filepath.Join(root, "c", "b", "é.txt"), "egy")
	if last := work(t, "copy", base+"/a/b", []string{"é.txt"}, base+"/c/b/", "append"); last["done"] != true {
		t.Fatalf("append: %v", last)
	}
	expect(t, filepath.Join(root, "c", "b", "é.txt"), "egyegy")
	if last := work(t, "move", base, []string{"c"}, base+"/d", "ask"); last["done"] != true {
		t.Fatalf("move: %v", last)
	}
	expect(t, filepath.Join(root, "d", "b", "é.txt"), "egyegy")
	if last := work(t, "move", base+"/d/b", []string{"é.txt"}, base+"/a/b/", "overwrite"); last["done"] != true {
		t.Fatalf("overwrite: %v", last)
	}
	expect(t, filepath.Join(root, "a", "b", "é.txt"), "egyegy")
	names := ""
	for _, item := range call(t, map[string]string{"action": "list", "path": base})["items"].([]any) {
		names += item.(map[string]any)["name"].(string) + " "
	}
	if names != ".. a d " {
		t.Fatal(names)
	}
}
