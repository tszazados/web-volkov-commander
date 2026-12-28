package main

import (
	"bufio"
	"bytes"
	"crypto/ecdsa"
	"crypto/elliptic"
	"crypto/rand"
	"crypto/tls"
	"crypto/x509"
	"encoding/json"
	"fmt"
	"io"
	"math/big"
	"net"
	"os"
	"path"
	"path/filepath"
	"strconv"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"golang.org/x/text/encoding/charmap"
)

// ftpCase: egy kiszolgáló; a root a fájljai helye ezen a gépen, a base ugyanez a kiszolgáló útvonalával.
type ftpCase struct {
	protocol   string
	port       int
	root, base string
	chmod      bool   // tud jogokat és időt állítani
	links      bool   // a listája mutatja a linkeket
	drive      string // nem hálózati kapcsolat: a már elérhető meghajtó
}

// TestFTPExternal: egy valódi, futó kiszolgálón. FTP_TEST="ftps 2121 /helyi/mappa /mappa/ott"; anna, testPassword.
func TestFTPExternal(t *testing.T) {
	fields := strings.Fields(os.Getenv("FTP_TEST"))
	if len(fields) < 4 {
		t.Skip("FTP_TEST is not set")
	}
	port, _ := strconv.Atoi(fields[1])
	testFTP(t, ftpCase{fields[0], port, fields[2], fields[3], true, true, ""})
}

func ftpLogin(t *testing.T, test ftpCase) {
	t.Helper()
	addSite(t, site{Name: "work", Protocol: test.protocol, Host: "127.0.0.1", Port: test.port, User: "anna", Path: test.base}, "")
	params := map[string]string{"password": "wrong"}
	answer := connect(t, params)
	if test.protocol == protocolFTPS {
		if answer["needs"] != "hostkey" || answer["hostKey"].(map[string]any)["type"] != "certificate" {
			t.Fatalf("the certificate was accepted without asking: %v", answer)
		}
		params["accept"] = answer["hostKey"].(map[string]any)["fingerprint"].(string)
		answer = connect(t, params)
	}
	if answer["needs"] != "password" || answer["message"] != "Wrong user name or password" {
		t.Fatalf("wrong password: %v", answer)
	}
	answer = connect(t, map[string]string{"password": testPassword})
	if answer["connected"] != true || answer["path"] != "net:work"+test.base {
		t.Fatalf("can't connect: %v", answer)
	}
}

func testFTP(t *testing.T, test ftpCase) {
	setup(t)
	root := test.root
	drive := test.drive
	if drive == "" {
		drive = "net:work"
		ftpLogin(t, test)
	}
	base := drive + strings.TrimSuffix(test.base, "/")

	large := make([]byte, 9<<20+123)
	_, _ = rand.Read(large)
	stamp := time.Unix(1600000000, 0)
	upload := func(name string, data []byte, mode string) {
		t.Helper()
		for offset := 0; offset == 0 || offset < len(data); offset += 4 << 20 {
			end := min(len(data), offset+4<<20)
			last := map[bool]string{true: "1"}[end == len(data)]
			if code, answer := ask(t, map[string]string{"action": "upload", "path": base + name, "token": "0123456789abcdef", "offset": strconv.Itoa(offset), "last": last, "time": "1600000000", "mode": mode}, data[offset:end]); code != 200 {
				t.Fatalf("upload %s: %s", name, answer)
			}
		}
	}
	upload("/a/árvíz/tűrő fúró.bin", large, "new")
	odd := " -x [1] ; (2).txt"
	if !test.chmod { // a "dir" alakú listában a kezdő szóköz nem látszik
		odd = odd[1:]
	}
	upload("/a/run.sh", []byte("#!/bin/sh\n"), "new")
	upload("/a/empty", nil, "new")
	upload("/a/"+odd, []byte("odd"), "new")
	expect(t, filepath.Join(root, "a/árvíz/tűrő fúró.bin"), string(large))
	expect(t, filepath.Join(root, "a/"+odd), "odd")
	expect(t, filepath.Join(root, "a/empty"), "")
	call(t, map[string]string{"action": "mkdir", "path": base + "/a", "name": "üres/mappa"})
	if test.chmod {
		if info, _ := os.Stat(filepath.Join(root, "a/run.sh")); !info.ModTime().Equal(stamp) {
			t.Fatalf("time: %v", info.ModTime())
		}
		call(t, map[string]string{"action": "attributes", "path": base + "/a", "data": `["run.sh"]`, "set": strconv.Itoa(0o755), "clear": "0"})
		if info, _ := os.Stat(filepath.Join(root, "a/run.sh")); info.Mode().Perm() != 0o755 {
			t.Fatalf("mode: %v", info.Mode())
		}
	}
	if test.links {
		must(t, os.Symlink("árvíz", filepath.Join(root, "a/link")))
		must(t, os.Symlink("missing", filepath.Join(root, "a/broken")))
		must(t, os.Symlink("run.sh", filepath.Join(root, "a/filelink")))
	}

	items := map[string]map[string]any{}
	for _, item := range call(t, map[string]string{"action": "list", "path": base + "/a"})["items"].([]any) {
		items[item.(map[string]any)["name"].(string)] = item.(map[string]any)
	}
	if items[odd]["size"] != 3.0 || items["árvíz"]["dir"] != true || items["empty"] == nil || items["üres"] == nil {
		t.Fatalf("list: %v", items)
	}
	if test.chmod && items["run.sh"]["mode"] != float64(0o755) {
		t.Fatalf("listed mode: %v", items["run.sh"])
	}
	if test.links && (items["link"]["dir"] != true || items["filelink"]["dir"] != false) {
		t.Fatalf("links: %v", items)
	}
	now := time.Now()
	must(t, os.WriteFile(filepath.Join(root, "now"), []byte("x"), 0o666))
	for _, item := range call(t, map[string]string{"action": "list", "path": base})["items"].([]any) {
		if entry := item.(map[string]any); entry["name"] == "now" && (entry["time"].(float64) < float64(now.Unix()-120) || entry["time"].(float64) > float64(now.Unix()+120)) {
			t.Fatalf("time zone: %v instead of %d", entry, now.Unix())
		}
	}
	must(t, os.Remove(filepath.Join(root, "now")))

	if test.links {
		// Szerkesztés linken át: a link megmarad, a célja íródik.
		if code, data := ask(t, map[string]string{"action": "save", "path": base + "/a/filelink", "force": "1"}, []byte("#!/bin/sh\n")); code != 200 {
			t.Fatalf("save through a link: %s", data)
		}
		if link, _ := os.Readlink(filepath.Join(root, "a/filelink")); link != "run.sh" {
			t.Fatal("the link was replaced")
		}
		if code, data := ask(t, map[string]string{"action": "scan", "path": base, "data": `["a"]`, "target": base + "/a/link/x"}, nil); code != 400 {
			t.Fatalf("copied into itself through a link: %s", data)
		}
		call(t, map[string]string{"action": "remove", "path": base + "/a/link"})
		expect(t, filepath.Join(root, "a/árvíz/tűrő fúró.bin"), string(large)) // csak a link tűnt el
		must(t, os.Remove(filepath.Join(root, "a/broken")))
		must(t, os.Remove(filepath.Join(root, "a/filelink")))
		if test.drive == "" {
			time.Sleep(listingTime)
		}
	}

	// Másolás a kiszolgálón belül, rákérdezés, felülírás, hozzáfűzés.
	if last := work(t, "copy", base, []string{"a"}, base+"/b", "ask"); last["done"] != true {
		t.Fatalf("copy: %v", last)
	}
	expect(t, filepath.Join(root, "b/árvíz/tűrő fúró.bin"), string(large))
	expect(t, filepath.Join(root, "b/empty"), "")
	if last := work(t, "copy", base+"/a", []string{"run.sh"}, base+"/b/", "ask"); last["exists"] != true {
		t.Fatalf("exists: %v", last)
	}
	if last := work(t, "copy", base+"/a", []string{"run.sh"}, base+"/b/", "overwrite"); last["done"] != true {
		t.Fatalf("overwrite: %v", last)
	}
	if last := work(t, "copy", base+"/a/árvíz", []string{"tűrő fúró.bin"}, base+"/b/run.sh", "append"); last["done"] != true {
		t.Fatalf("append: %v", last)
	}
	expect(t, filepath.Join(root, "b/run.sh"), "#!/bin/sh\n"+string(large))
	for _, target := range []string{base + "/a", base + "/a/x"} {
		if code, _ := ask(t, map[string]string{"action": "scan", "path": base, "data": `["a"]`, "target": target}, nil); code != 400 {
			t.Fatal("copied into itself: " + target)
		}
	}
	// Áthelyezés egyben, meglévő mappába olvasztva, törlés.
	if last := work(t, "move", base, []string{"b"}, base+"/c", "ask"); last["done"] != true {
		t.Fatalf("move: %v", last)
	}
	call(t, map[string]string{"action": "mkdirs", "path": base + "/d/a"})
	if last := work(t, "move", base, []string{"a"}, base+"/d/", "ask"); last["done"] != true {
		t.Fatalf("merge: %v", last)
	}
	if _, err := os.Stat(filepath.Join(root, "a")); err == nil {
		t.Fatal("the moved directory is still there")
	}
	expect(t, filepath.Join(root, "d/a/árvíz/tűrő fúró.bin"), string(large))
	call(t, map[string]string{"action": "remove", "path": base + "/c", "emptied": "1"})
	if _, err := os.Stat(filepath.Join(root, "c/run.sh")); err != nil {
		t.Fatal("a directory that isn't empty was removed")
	}
	call(t, map[string]string{"action": "remove", "path": base + "/c/run.sh"})
	if stat := call(t, map[string]string{"action": "stat", "path": base + "/c/run.sh"}); stat["exists"] != false {
		t.Fatalf("a removed file still exists: %v", stat)
	}

	// Letöltés, olvasás a közepéből, keresés, szerkesztő.
	file := base + "/d/a/árvíz/tűrő fúró.bin"
	if _, data := ask(t, map[string]string{"action": "download", "path": file}, nil); !bytes.Equal(data, large) {
		t.Fatal("download differs")
	}
	for range 3 {
		if _, data := ask(t, map[string]string{"action": "read", "path": file, "offset": "5000000", "length": "1000"}, nil); !bytes.Equal(data, large[5000000:5001000]) {
			t.Fatal("read differs")
		}
	}
	if _, data := ask(t, map[string]string{"action": "read", "path": file, "offset": strconv.Itoa(len(large) - 10), "length": "1000"}, nil); !bytes.Equal(data, large[len(large)-10:]) {
		t.Fatal("reading the end differs")
	}
	if test.chmod {
		goesOn(t, base, root, map[bool]time.Duration{true: listingTime, false: time.Millisecond}[test.drive == ""])
	}
	upload("/note.txt", []byte("old"), "new")
	code, data := ask(t, map[string]string{"action": "save", "path": base + "/note.txt", "force": "1"}, []byte("Árvíz KERESETT szöveg"))
	if code != 200 {
		t.Fatalf("save: %s", data)
	}
	saved := map[string]int64{}
	_ = json.Unmarshal(data, &saved)
	if code, data := ask(t, map[string]string{"action": "save", "path": base + "/note.txt", "time": strconv.FormatInt(saved["time"], 10), "size": strconv.FormatInt(saved["size"], 10)}, []byte("Árvíz KERESETT szöveg 2")); code != 200 || strings.Contains(string(data), "changed") {
		t.Fatalf("second save: %s", data)
	}
	if code, data := ask(t, map[string]string{"action": "save", "path": base + "/note.txt", "time": "1", "size": "1"}, []byte("x")); code != 200 || !strings.Contains(string(data), `"changed":true`) {
		t.Fatalf("save over a changed file: %s", data)
	}
	upload("/note.txt", []byte("!"), "append")
	expect(t, filepath.Join(root, "note.txt"), "Árvíz KERESETT szöveg 2!")
	sameTree(t, base)
	if _, found := ask(t, map[string]string{"action": "findfiles", "path": base, "mask": "*.txt", "text": "a2VyZXNldHQ="}, nil); !strings.Contains(string(found), base+"/note.txt") {
		t.Fatalf("find: %s", found)
	}
	list, _ := json.Marshal([]string{base})
	if _, sizes := ask(t, map[string]string{"action": "sizes", "data": string(list)}, nil); !strings.Contains(string(sizes), `"done":true`) || !strings.Contains(string(sizes), `"denied":0`) {
		t.Fatalf("sizes: %s", sizes)
	}
	if info := call(t, map[string]string{"action": "info", "path": base}); info["device"] != strings.ToUpper(test.protocol) {
		t.Fatalf("info: %v", info)
	}
	if code, data := ask(t, map[string]string{"action": "mkdir", "path": base, "name": "x\r\nDELE note.txt"}, nil); code != 400 && test.drive == "" {
		t.Fatalf("a command was smuggled in a name: %s", data)
	}
	expect(t, filepath.Join(root, "note.txt"), "Árvíz KERESETT szöveg 2!")

	// Teljes törlés.
	if test.drive != "" { // itt ez egy szabályos név
		must(t, os.Remove(filepath.Join(root, "x\r\nDELE note.txt")))
	}
	for _, name := range []string{"c", "d", "note.txt"} {
		items := call(t, map[string]string{"action": "scan", "path": base, "data": `["` + name + `"]`, "move": "1"})["items"].([]any)
		for i := len(items) - 1; i >= 0; i-- {
			call(t, map[string]string{"action": "stat", "path": items[i].(map[string]any)["from"].(string)})
			if item := items[i].(map[string]any); item["remove"] != true {
				list, _ := json.Marshal([]any{item})
				if code, answer := ask(t, map[string]string{"action": "delete", "data": string(list)}, nil); code != 200 || !strings.Contains(string(answer), `"done":true`) {
					left, _ := os.ReadDir(filepath.Join(root, name))
					t.Fatalf("delete %v: %s %v", item, answer, left)
				}
			}
		}
	}
	if left, _ := os.ReadDir(root); len(left) > 0 {
		t.Fatalf("left behind: %v", left)
	}
	if test.drive != "" {
		return
	}
	pool := sessions["work"].files.(ftpFiles).pool
	time.Sleep(100 * time.Millisecond)
	pool.lock.Lock()
	defer pool.lock.Unlock()
	if pool.open != len(pool.idle) || pool.open > 3 {
		t.Fatalf("connections: %d open, %d idle", pool.open, len(pool.idle))
	}
}

// ftpServer: kis kiszolgáló a tesztekhez. A dos változat egy régi windowsos: "dir" alakú lista helyi időben,
// Windows-1250-es nevek, csak PASV, és az átnevezés nem ír felül meglévő fájlt.
type ftpServer struct {
	root      string
	dos       bool
	tls       atomic.Pointer[tls.Config]
	port      int
	passwords atomic.Int32
	lie       atomic.Bool // a nem létező záró válasz helyett hibát ad a letöltés végén
}

func testCertificate(t *testing.T) *tls.Config {
	key, err := ecdsa.GenerateKey(elliptic.P256(), rand.Reader)
	must(t, err)
	template := &x509.Certificate{SerialNumber: big.NewInt(time.Now().UnixNano()), NotAfter: time.Now().Add(time.Hour)}
	raw, err := x509.CreateCertificate(rand.Reader, template, template, &key.PublicKey, key)
	must(t, err)
	return &tls.Config{Certificates: []tls.Certificate{{Certificate: [][]byte{raw}, PrivateKey: key}}}
}

func startFTP(t *testing.T, dos, secure bool) *ftpServer {
	listener, err := net.Listen("tcp", "127.0.0.1:0")
	must(t, err)
	t.Cleanup(func() { listener.Close() })
	s := &ftpServer{root: t.TempDir(), dos: dos, port: listener.Addr().(*net.TCPAddr).Port}
	if secure {
		s.tls.Store(testCertificate(t))
	}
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

func (s *ftpServer) serve(conn net.Conn) {
	defer func() { conn.Close() }()
	reader := bufio.NewReader(conn)
	say := func(text string) {
		if s.dos {
			text, _ = charmap.Windows1250.NewEncoder().String(text)
		}
		fmt.Fprint(conn, text+"\r\n")
	}
	config := s.tls.Load()
	var passive net.Listener
	in, offset, from, logged := "/", int64(0), "", false
	say("220 hello")
	for {
		line, err := reader.ReadString('\n')
		if err != nil {
			return
		}
		line = strings.TrimRight(line, "\r\n")
		if s.dos && !strings.HasPrefix(line, "PASS ") {
			line, _ = charmap.Windows1250.NewDecoder().String(line)
		}
		verb, argument, _ := strings.Cut(line, " ")
		if verb != "USER" && verb != "PASS" && verb != "AUTH" && !logged {
			say("530 log in first")
			continue
		}
		place := argument
		if !path.IsAbs(place) {
			place = path.Join(in, place)
		}
		file := filepath.Join(s.root, filepath.FromSlash(path.Clean(place)))
		transfer := func(work func(data net.Conn) error) {
			data, err := passive.Accept()
			passive.Close()
			if err != nil {
				return
			}
			defer data.Close()
			say("150 go")
			if config != nil {
				secure := tls.Server(data, config)
				_ = secure.Handshake() // üres listánál is
				data = secure
			}
			err = work(data)
			data.Close()
			if err != nil || s.lie.Load() {
				say("426 broken")
				return
			}
			say("226 done")
		}
		done := func(err error, code string) {
			if err != nil {
				say("550 failed")
				return
			}
			say(code + " ok")
		}
		switch verb {
		case "AUTH":
			if config == nil {
				say("502 no")
				continue
			}
			say("234 ok")
			conn = tls.Server(conn, config)
			reader = bufio.NewReader(conn)
		case "USER":
			say("331 password?")
		case "PASS":
			s.passwords.Add(1)
			if logged = argument == testPassword; logged {
				say("230 welcome")
			} else {
				say("530 wrong")
			}
		case "FEAT":
			if s.dos {
				say("211-Features:\r\n SIZE\r\n MDTM\r\n211 End")
			} else {
				say("211-Features:\r\n SIZE\r\n MDTM\r\n MFMT\r\n UTF8\r\n MLST type*;size*;modify*;unix.mode;\r\n211 End")
			}
		case "OPTS", "TYPE", "PBSZ", "PROT", "NOOP":
			say("200 ok")
		case "SYST":
			say(map[bool]string{true: "215 Windows_NT", false: "215 UNIX Type: L8"}[s.dos])
		case "PWD":
			say(`257 "/" here`)
		case "EPSV", "PASV":
			if verb == "EPSV" && s.dos {
				say("500 what?")
				continue
			}
			passive, _ = net.Listen("tcp", "127.0.0.1:0")
			port := passive.Addr().(*net.TCPAddr).Port
			if verb == "EPSV" {
				say(fmt.Sprintf("229 ok (|||%d|)", port))
			} else {
				say(fmt.Sprintf("227 ok (192,168,99,99,%d,%d)", port>>8, port&255)) // hamis cím, mint NAT mögött
			}
		case "REST":
			offset, _ = strconv.ParseInt(argument, 10, 64)
			say("350 ok")
		case "CWD":
			if info, err := os.Stat(file); err != nil || !info.IsDir() {
				say("550 no such directory")
				continue
			}
			in = path.Clean(place)
			say("250 ok")
		case "SIZE", "MDTM":
			info, err := os.Stat(file)
			if err != nil || info.IsDir() {
				say("550 no such file")
			} else if verb == "SIZE" {
				say(fmt.Sprintf("213 %d", info.Size()))
			} else {
				say("213 " + info.ModTime().UTC().Format("20060102150405"))
			}
		case "MLST", "MLSD", "LIST":
			facts := func(info os.FileInfo) string {
				kind := map[bool]string{true: "dir", false: "file"}[info.IsDir()]
				return fmt.Sprintf("type=%s;size=%d;modify=%s;unix.mode=0%o; %s", kind, info.Size(), info.ModTime().UTC().Format("20060102150405"), info.Mode().Perm(), info.Name())
			}
			if verb != "LIST" && s.dos {
				say("500 what?")
				continue
			}
			if verb == "MLST" {
				if info, err := os.Stat(file); err != nil {
					say("550 no such file")
				} else {
					say("250-here\r\n " + facts(info) + "\r\n250 end")
				}
				continue
			}
			if verb == "LIST" && argument == "" {
				file = filepath.Join(s.root, in)
			}
			entries, err := os.ReadDir(file)
			if err != nil {
				passive.Close()
				say("550 no such directory")
				continue
			}
			transfer(func(data net.Conn) error {
				for _, entry := range entries {
					info, _ := entry.Info()
					text := facts(info)
					if verb == "LIST" {
						size := map[bool]string{true: "<DIR>         ", false: fmt.Sprintf("%14d", info.Size())}[info.IsDir()]
						text = info.ModTime().UTC().Add(-5*time.Hour).Format("01-02-06  03:04PM") + "       " + size + " " + info.Name()
						text, _ = charmap.Windows1250.NewEncoder().String(text)
					}
					fmt.Fprint(data, text+"\r\n")
				}
				return nil
			})
		case "RETR":
			input, err := os.Open(file)
			if err != nil {
				passive.Close()
				say("550 no such file")
				continue
			}
			_, _ = input.Seek(offset, io.SeekStart)
			offset = 0
			transfer(func(data net.Conn) error { _, err := io.Copy(data, input); return err })
			input.Close()
		case "STOR", "APPE":
			flags := map[string]int{"STOR": os.O_TRUNC, "APPE": os.O_APPEND}[verb]
			output, err := os.OpenFile(file, os.O_WRONLY|os.O_CREATE|flags, 0o644)
			if err != nil {
				passive.Close()
				say("553 can't write")
				continue
			}
			transfer(func(data net.Conn) error { _, err := io.Copy(output, data); return err })
			output.Close()
		case "MKD":
			done(os.Mkdir(file, 0o755), "257")
		case "RMD", "DELE":
			info, err := os.Lstat(file)
			if err == nil && info.IsDir() != (verb == "RMD") {
				err = os.ErrInvalid
			}
			if err == nil {
				err = os.Remove(file)
			}
			done(err, "250")
		case "RNFR":
			from = file
			say("350 to?")
		case "RNTO":
			if _, err := os.Stat(file); err == nil && s.dos {
				say("550 the file exists")
				continue
			}
			done(os.Rename(from, file), "250")
		case "MFMT":
			stamp, name, _ := strings.Cut(argument, " ")
			moment, _ := time.Parse("20060102150405", stamp)
			done(os.Chtimes(filepath.Join(s.root, name), moment, moment), "213")
		case "SITE":
			fields := strings.SplitN(argument, " ", 3)
			if s.dos || len(fields) < 3 {
				say("500 what?")
				continue
			}
			bits, _ := strconv.ParseUint(fields[1], 8, 32)
			done(os.Chmod(filepath.Join(s.root, fields[2]), os.FileMode(bits)), "200")
		default:
			say("500 what?")
		}
	}
}

func TestFTP(t *testing.T) {
	for name, test := range map[string]struct{ dos, secure bool }{"modern": {false, false}, "modern-tls": {false, true}, "dos": {true, false}, "dos-tls": {true, true}} {
		t.Run(name, func(t *testing.T) {
			server := startFTP(t, test.dos, test.secure)
			protocol := map[bool]string{true: protocolFTPS, false: protocolFTP}[test.secure]
			testFTP(t, ftpCase{protocol, server.port, server.root, "/", !test.dos, false, ""})
		})
	}
}

func TestFTPSecurity(t *testing.T) {
	setup(t)
	// Titkosítás nélküli kiszolgálónak az FTPS nem adja oda a jelszót.
	plain := startFTP(t, false, false)
	addSite(t, site{Name: "work", Protocol: protocolFTPS, Host: "127.0.0.1", Port: plain.port, User: "anna"}, "")
	if code, data := ask(t, map[string]string{"action": "connect", "name": "work", "password": testPassword}, nil); code != 400 || !strings.Contains(string(data), "encryption") || plain.passwords.Load() != 0 {
		t.Fatalf("fell back to plain FTP: %d %s", code, data)
	}
	call(t, map[string]string{"action": "siteremove", "name": "work"})

	server := startFTP(t, false, true)
	secure := site{Name: "work", Protocol: protocolFTPS, Host: "127.0.0.1", Port: server.port, User: "anna"}
	addSite(t, secure, "")
	answer := connect(t, map[string]string{"password": testPassword, "save": "1"})
	if answer["needs"] != "hostkey" || server.passwords.Load() != 0 {
		t.Fatalf("password sent before the certificate was accepted: %v", answer)
	}
	fingerprint := answer["hostKey"].(map[string]any)["fingerprint"].(string)
	connect(t, map[string]string{"password": testPassword, "save": "1", "accept": fingerprint})
	if network.Sites[0].Password == "" {
		t.Fatal("the password wasn't saved")
	}
	dropSession("work")
	call(t, map[string]string{"action": "list", "path": "net:work/"}) // a mentett jelszóval

	// Másik tanúsítvány: rákérdez, a jelszó nem megy el.
	server.tls.Store(testCertificate(t))
	dropSession("work")
	before := server.passwords.Load()
	if code, _ := ask(t, map[string]string{"action": "list", "path": "net:work/"}, nil); code != 428 {
		t.Fatal(code)
	}
	answer = connect(t, map[string]string{})
	if details, _ := answer["hostKey"].(map[string]any); details["changed"] != true || details["known"] != fingerprint || server.passwords.Load() != before {
		t.Fatalf("changed certificate: %v", answer)
	}

	// A mentett jelszó nem mehet át sima FTP-re, és kérésre elfelejti.
	addSite(t, secure, "work")
	if network.Sites[0].Password == "" {
		t.Fatal("editing forgot the password")
	}
	data, _ := json.Marshal(secure)
	call(t, map[string]string{"action": "sitesave", "data": string(data), "old": "work", "forget": "1"})
	if network.Sites[0].Password != "" {
		t.Fatal("the password wasn't forgotten")
	}
	network.Sites[0].Password = protected(t)
	secure.Protocol = protocolFTP
	addSite(t, secure, "work")
	if network.Sites[0].Password != "" {
		t.Fatal("the saved password was kept for plain FTP")
	}
}

// TestFTPIncomplete: ha a kiszolgáló a végén hibát jelez, a másolat nem számít késznek.
func TestFTPIncomplete(t *testing.T) {
	setup(t)
	server := startFTP(t, false, false)
	ftpLogin(t, ftpCase{protocol: protocolFTP, port: server.port, base: "/"})
	must(t, os.WriteFile(filepath.Join(server.root, "a"), []byte("content"), 0o644))
	server.lie.Store(true)
	if last := work(t, "copy", "net:work/", []string{"a"}, "net:work/b", "ask"); last["error"] == nil {
		t.Fatalf("%v", last)
	}
	if _, err := os.Stat(filepath.Join(server.root, "b")); err == nil {
		t.Fatal("an incomplete copy got its final name")
	}
	if code, _ := ask(t, map[string]string{"action": "list", "path": "net:work/"}, nil); code == 200 {
		t.Fatal("an incomplete list was accepted")
	}
}

func TestListLine(t *testing.T) {
	now := time.Date(2026, 1, 10, 12, 0, 0, 0, time.UTC)
	for line, want := range map[string]string{
		"-rw-r--r--   1 anna     users        1234 Dec 23 21:05 a b  c.txt":  "a b  c.txt 1234 -rw-r--r-- 2025-12-23 21:05",
		"-rw-r--r--   1 anna     users        1234 Jan 10 21:05  space":      " space 1234 -rw-r--r-- 2026-01-10 21:05",
		"drwxr-sr-x+  2 1000     domain users 4096 Feb 29  2024 dir":         "dir 4096 dgrwxr-xr-x 2024-02-29 00:00",
		"lrwxrwxrwx   1 0        0               5 Mar  1  2020 link -> a/b": "link 5 Lrwxrwxrwx 2020-03-01 00:00",
		"-rw-r--r--   1 anna           77 23 Dec 21:05 nogroup":              "nogroup 77 -rw-r--r-- 2025-12-23 21:05",
		"-rwxr-xr-x 1 a b 9 2024-05-06 07:08 iso":                            "iso 9 -rwxr-xr-x 2024-05-06 07:08",
		"-rw-r--r--   1 user 2020     300 Jan  2  2019 12 Jan 2018 x":        "12 Jan 2018 x 300 -rw-r--r-- 2019-01-02 00:00",
		"12-23-25  12:05AM       <DIR>          Program Files":               "Program Files 0 drwxr-xr-x 2025-12-23 00:05",
		"12-23-2025  09:05PM            1,234 x.exe":                         "x.exe 1234 -rw-r--r-- 2025-12-23 21:05",
		"total 12": "", "": "", "garbage": "",
	} {
		info, ok := listLine(line, now)
		got := ""
		if ok {
			got = fmt.Sprintf("%s %d %s %s", info.name, info.size, info.mode, info.time.Format("2006-01-02 15:04"))
		}
		if got != want {
			t.Errorf("%q\n got %q\nwant %q", line, got, want)
		}
	}
}
