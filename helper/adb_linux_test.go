package main

import (
	"bytes"
	"encoding/binary"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net"
	"os"
	"os/exec"
	"path/filepath"
	"slices"
	"strconv"
	"strings"
	"sync"
	"syscall"
	"testing"
	"time"
)

// fakeADB: egy adb-kiszolgáló, amelynek a „telefonja" ez a gép: a parancsokat a saját sh-ja futtatja, a sync a saját fájljait mutatja.
type fakeADB struct {
	devices  string
	features string
	lock     sync.Mutex
	open     map[net.Conn]bool
	commands []string
}

func startFakeADB(t *testing.T, devices, features string) *fakeADB {
	t.Helper()
	listener, err := net.Listen("tcp", "127.0.0.1:0")
	must(t, err)
	fake, before := &fakeADB{devices: devices, features: features, open: map[net.Conn]bool{}}, adbAddress
	adbAddress = listener.Addr().String()
	t.Cleanup(func() {
		listener.Close()
		fake.cut()
		adbAddress = before
		phonesLock.Lock()
		clear(phones)
		phonesLock.Unlock()
	})
	go func() {
		for {
			conn, err := listener.Accept()
			if err != nil {
				return
			}
			fake.lock.Lock()
			fake.open[conn] = true
			fake.lock.Unlock()
			go func() {
				fake.serve(conn)
				conn.Close()
				fake.lock.Lock()
				delete(fake.open, conn)
				fake.lock.Unlock()
			}()
		}
	}()
	return fake
}

func (f *fakeADB) cut() {
	f.lock.Lock()
	defer f.lock.Unlock()
	for conn := range f.open {
		conn.Close()
	}
}

func (f *fakeADB) set(devices string) {
	f.lock.Lock()
	defer f.lock.Unlock()
	f.devices = devices
}

func (f *fakeADB) serve(conn net.Conn) {
	for {
		var head [4]byte
		if _, err := io.ReadFull(conn, head[:]); err != nil {
			return
		}
		length, _ := strconv.ParseUint(string(head[:]), 16, 16)
		request := make([]byte, length)
		if _, err := io.ReadFull(conn, request); err != nil {
			return
		}
		f.lock.Lock()
		devices := f.devices
		f.lock.Unlock()
		text := func(answer string) { fmt.Fprintf(conn, "OKAY%04x%s", len(answer), answer) }
		service := string(request)
		switch {
		case service == "host:devices-l":
			text(devices)
			return
		case strings.HasPrefix(service, "host-serial:") && strings.HasSuffix(service, ":features"):
			text(f.features)
			return
		case strings.HasPrefix(service, "host:transport:"):
			if serial := strings.TrimPrefix(service, "host:transport:"); !strings.Contains(devices, serial+" ") {
				refusal := "device '" + serial + "' not found"
				fmt.Fprintf(conn, "FAIL%04x%s", len(refusal), refusal)
				return
			}
			fmt.Fprint(conn, "OKAY")
		case service == "sync:":
			fmt.Fprint(conn, "OKAY")
			f.sync(conn)
			return
		case strings.HasPrefix(service, "shell,v2,raw:"):
			fmt.Fprint(conn, "OKAY")
			f.shell(conn, strings.TrimPrefix(service, "shell,v2,raw:"))
			return
		default:
			fmt.Fprintf(conn, "FAIL%04x%s", 7, "unknown")
			return
		}
	}
}

func fakeStat(kind string, info os.FileInfo, err error) []byte {
	raw := append([]byte(kind), make([]byte, statLength-4)...)
	if err != nil {
		var code syscall.Errno
		errors.As(err, &code)
		binary.LittleEndian.PutUint32(raw[4:], uint32(code))
		return raw
	}
	stat := info.Sys().(*syscall.Stat_t)
	binary.LittleEndian.PutUint64(raw[8:], stat.Dev)
	binary.LittleEndian.PutUint32(raw[24:], stat.Mode)
	binary.LittleEndian.PutUint64(raw[40:], uint64(stat.Size))
	binary.LittleEndian.PutUint64(raw[56:], uint64(stat.Mtim.Sec))
	return raw
}

func (f *fakeADB) sync(conn net.Conn) {
	for {
		var head [8]byte
		if _, err := io.ReadFull(conn, head[:]); err != nil {
			return
		}
		raw := make([]byte, binary.LittleEndian.Uint32(head[4:]))
		if _, err := io.ReadFull(conn, raw); err != nil {
			return
		}
		name := string(raw)
		switch kind := string(head[:4]); kind {
		case "LST2":
			info, err := os.Lstat(name)
			_, _ = conn.Write(fakeStat(kind, info, err))
		case "STA2":
			info, err := os.Stat(name)
			_, _ = conn.Write(fakeStat(kind, info, err))
		case "LIST", "LIS2":
			item, length := "DENT", 16
			if kind == "LIS2" {
				item, length = "DNT2", statLength
			}
			if entries, err := os.ReadDir(name); err == nil {
				for _, entry := range append([]string{".", ".."}, func() (names []string) {
					for _, entry := range entries {
						names = append(names, entry.Name())
					}
					return names
				}()...) {
					info, err := os.Lstat(name + "/" + entry)
					answer := fakeStat(item, info, err)
					if kind == "LIST" { // a régi alak mérete csak 32 bites: a segédprogramnak nem szabad elhinnie
						answer = append([]byte(item), make([]byte, 12)...)
					}
					answer = binary.LittleEndian.AppendUint32(answer, uint32(len(entry)))
					_, _ = conn.Write(append(answer, entry...))
				}
			}
			_, _ = conn.Write(append([]byte("DONE"), make([]byte, length)...))
		default:
			return
		}
	}
}

func (f *fakeADB) shell(conn net.Conn, line string) {
	f.lock.Lock()
	f.commands = append(f.commands, line)
	f.lock.Unlock()
	command := exec.Command("sh", "-c", line)
	command.Env = append(os.Environ(), "LC_ALL=C")
	input, _ := command.StdinPipe()
	var writing sync.Mutex
	command.Stdout = fakeStream{conn, &writing, shellOut}
	command.Stderr = fakeStream{conn, &writing, shellProblem}
	if command.Start() != nil {
		return
	}
	go func() {
		for {
			var head [5]byte
			if _, err := io.ReadFull(conn, head[:]); err != nil {
				_ = command.Process.Kill()
				return
			}
			if head[0] == shellCloseIn {
				input.Close()
				continue
			}
			if _, err := io.CopyN(input, conn, int64(binary.LittleEndian.Uint32(head[1:]))); err != nil {
				return
			}
		}
	}()
	_ = command.Wait()
	_, _ = fakeStream{conn, &writing, shellExit}.Write([]byte{byte(command.ProcessState.ExitCode())})
}

type fakeStream struct {
	conn net.Conn
	lock *sync.Mutex
	kind byte
}

func (s fakeStream) Write(data []byte) (int, error) {
	s.lock.Lock()
	defer s.lock.Unlock()
	packet := binary.LittleEndian.AppendUint32([]byte{s.kind}, uint32(len(data)))
	if _, err := s.conn.Write(append(packet, data...)); err != nil {
		return 0, err
	}
	return len(data), nil
}

const (
	onePhone    = "R58M12ABCDE            device usb:1-2 product:oriole model:Pixel_6 device:oriole transport_id:3\n"
	newFeatures = "shell_v2,cmd,stat_v2,ls_v2,fixed_push_mkdir"
	oldFeatures = "shell_v2,cmd,stat_v2"
)

// TestPhoneFiles: egy telefonon ugyanaz megy, mint egy FTP-kiszolgálón, linkekkel és jogokkal együtt.
func TestPhoneFiles(t *testing.T) {
	for name, features := range map[string]string{"new": newFeatures, "old": oldFeatures} {
		t.Run(name, func(t *testing.T) {
			startFakeADB(t, onePhone, features)
			root := t.TempDir()
			testFTP(t, ftpCase{protocol: "adb", root: root, base: root, chmod: true, links: true, drive: "net:adb-Pixel_6"})
		})
	}
	t.Run("tools", func(t *testing.T) {
		needs(t, "zip")
		startFakeADB(t, onePhone, newFeatures)
		setup(t)
		root := t.TempDir()
		sameTools(t, root, "net:adb-Pixel_6"+root)
	})
}

func TestPhoneNames(t *testing.T) {
	setup(t)
	fake := startFakeADB(t, onePhone, newFeatures)
	list := func(start string) (bool, []map[string]any) {
		t.Helper()
		answer := call(t, map[string]string{"action": "phones", "start": start})
		phones := []map[string]any{}
		for _, item := range answer["phones"].([]any) {
			phones = append(phones, item.(map[string]any))
		}
		return answer["adb"].(bool), phones
	}
	if _, phones := list(""); len(phones) != 1 || phones[0]["path"] != "net:adb-Pixel_6/sdcard" || phones[0]["title"] != "Pixel 6" || phones[0]["problem"] != "" {
		t.Fatalf("%v", phones)
	}
	root := t.TempDir()
	must(t, os.WriteFile(filepath.Join(root, "x'$(id) `y`"), []byte("alma"), 0o644))
	read := func(name string) (int, string) {
		code, data := ask(t, map[string]string{"action": "read", "path": "net:" + name + root + "/x'$(id) `y`", "offset": "0", "length": "100"}, nil)
		return code, string(data)
	}
	if code, data := read("adb-Pixel_6"); code != 200 || data != "alma" {
		t.Fatalf("%d %s", code, data)
	}

	// Kettő egyforma: a sorozatszámukkal; a harmadik nem engedélyezte.
	fake.set(onePhone + "192.168.1.5:5555 device product:oriole model:Pixel_6 device:oriole transport_id:4\nFA79 unauthorized usb:1-3 transport_id:5\nX1 no permissions (missing udev rules? user is in the plugdev group); see [http://developer.android.com/tools/device.html] usb:1-4 transport_id:6\n")
	_, phones := list("")
	if len(phones) != 4 || phones[0]["name"] != "adb-Pixel_6-R58M12ABCDE" || phones[1]["name"] != "adb-Pixel_6-192.168.1.5_5555" || phones[2]["name"] != "adb-FA79" ||
		!strings.Contains(phones[2]["problem"].(string), "Allow USB debugging") || !strings.Contains(phones[3]["problem"].(string), "udev") {
		t.Fatalf("%v", phones)
	}
	if code, data := read("adb-Pixel_6-192.168.1.5_5555"); code != 200 || data != "alma" {
		t.Fatalf("%d %s", code, data)
	}
	if code, data := read("adb-Pixel_6"); code != 400 || !strings.Contains(data, "more phones") {
		t.Fatalf("one of two was chosen: %d %s", code, data)
	}
	if code, data := read("adb-FA79"); code != 400 || !strings.Contains(data, "Allow USB debugging") {
		t.Fatalf("%d %s", code, data)
	}

	// Kihúzták, aztán újra bedugták: a régi kapcsolat helyett új kell.
	fake.set("")
	fake.cut()
	if code, data := read("adb-Pixel_6"); code != 400 || !strings.Contains(data, `"lost":true`) {
		t.Fatalf("%d %s", code, data)
	}
	fake.set(strings.Replace(onePhone, "transport_id:3", "transport_id:7", 1))
	if code, data := read("adb-Pixel_6"); code != 200 || data != "alma" {
		t.Fatalf("%d %s", code, data)
	}
	fake.cut() // csak az adb indult újra
	if code, data := read("adb-Pixel_6"); code != 200 || data != "alma" {
		t.Fatalf("%d %s", code, data)
	}

	// A hibák a szokásos üzenetek.
	for path, want := range map[string]string{root + "/nincs": "Directory not found", "/proc/1/fd": "Access denied"} {
		if want == "Access denied" && os.Getuid() == 0 {
			continue
		}
		if code, data := ask(t, map[string]string{"action": "list", "path": "net:adb-Pixel_6" + path}, nil); code != 400 || !strings.Contains(string(data), want) {
			t.Fatalf("%s: %d %s", path, code, data)
		}
	}
	if info := call(t, map[string]string{"action": "info", "path": "net:adb-Pixel_6" + root}); info["device"] != "ADB" || info["total"].(float64) < 1 || info["free"].(float64) < 1 {
		t.Fatalf("%v", info)
	}
	fake.features = "shell_v2"
	fake.set(strings.Replace(onePhone, "transport_id:3", "transport_id:8", 1))
	if code, data := read("adb-Pixel_6"); code != 400 || !strings.Contains(data, "Android 8") {
		t.Fatalf("%d %s", code, data)
	}
}

func TestPhoneWithoutADB(t *testing.T) {
	setup(t)
	before := adbAddress
	defer func() { adbAddress = before }()
	adbAddress = "127.0.0.1:1"
	for _, name := range []string{"PATH", "ANDROID_HOME", "ANDROID_SDK_ROOT", "HOME", "LOCALAPPDATA"} {
		t.Setenv(name, t.TempDir())
	}
	if _, err := os.Stat("/usr/lib/android-sdk/platform-tools/adb"); err == nil {
		t.Skip("this computer has adb")
	}
	for _, start := range []string{"", "1"} {
		if answer := call(t, map[string]string{"action": "phones", "start": start}); answer["adb"] != false {
			t.Fatalf("%v", answer)
		}
	}
	if code, data := ask(t, map[string]string{"action": "list", "path": "net:adb-Pixel_6/sdcard"}, nil); code != 400 || !strings.Contains(string(data), "drive list") {
		t.Fatalf("%d %s", code, data)
	}
}

// TestPhoneFull: ha írás közben betelik a tárhely, az derüljön ki, és ne maradjon csonka fájl a jó helyén.
func TestPhoneFull(t *testing.T) {
	setup(t)
	startFakeADB(t, onePhone, newFeatures)
	files, err := openPhone("adb-Pixel_6")
	must(t, err)
	file, err := files.OpenFile("/dev/full", os.O_WRONLY|os.O_TRUNC, 0)
	must(t, err)
	_, writeError := file.Write(make([]byte, 4<<20))
	if closeError := file.Close(); writeError == nil {
		writeError = closeError
	}
	if writeError == nil || !strings.Contains(explain(writeError), "No space left") {
		t.Fatalf("%v", writeError)
	}
	if _, err := files.OpenFile("/nincs/ilyen", os.O_WRONLY|os.O_CREATE|os.O_EXCL, 0); !errors.Is(err, os.ErrNotExist) {
		t.Fatalf("%v", err)
	}
}

// TestAndroidFiles: egy valódi (vagy emulált) telefonon, a gép adb-jével: ANDROID_TEST_APK, mint a TestAndroidnál.
func TestAndroidFiles(t *testing.T) {
	if os.Getenv("ANDROID_TEST_APK") == "" {
		t.Skip("ANDROID_TEST_APK is not set")
	}
	setup(t)
	phones := call(t, map[string]string{"action": "phones", "start": "1"})["phones"].([]any)
	if len(phones) != 1 {
		t.Fatalf("%v", phones)
	}
	phone := phones[0].(map[string]any)
	t.Logf("%v", phone)
	if phone["problem"] != "" || phone["total"].(float64) < 1 || phone["free"].(float64) < 1 {
		t.Fatalf("%v", phone)
	}
	for _, folder := range []string{phone["path"].(string), "net:" + phone["name"].(string) + "/data/local/tmp"} {
		t.Run(folder[strings.LastIndex(folder, "/")+1:], func(t *testing.T) { realPhone(t, folder) })
	}
	root := call(t, map[string]string{"action": "list", "path": "net:" + phone["name"].(string) + "/"})["items"].([]any)
	found := map[string]bool{}
	for _, item := range root {
		found[item.(map[string]any)["name"].(string)] = item.(map[string]any)["dir"].(bool)
	}
	if !found["sdcard"] || !found["system"] {
		t.Fatalf("root: %v", found)
	}
	info := call(t, map[string]string{"action": "info", "path": phone["path"].(string)})
	if t.Logf("%v", info); !strings.Contains(info["network"].(string), ", Android ") {
		t.Fatalf("%v", info)
	}
}

func realPhone(t *testing.T, folder string) {
	base := folder + "/árvíz 'tűrő' $(id)"
	call(t, map[string]string{"action": "mkdirs", "path": base + "/a/b"})
	large := bytes.Repeat([]byte("0123456789abcdef\x00\r\n\xff"), 500_000) // 10 MB
	upload := func(name string, data []byte) {
		t.Helper()
		for offset := 0; offset == 0 || offset < len(data); offset += 1 << 20 {
			end := min(len(data), offset+1<<20)
			last := map[bool]string{true: "1"}[end == len(data)]
			for _, again := range []string{"", "1"} { // minden darab kétszer, mintha a válasz elveszett volna
				if code, answer := ask(t, map[string]string{"action": "upload", "path": base + name, "token": "0123456789abcdef", "offset": strconv.Itoa(offset), "last": last, "again": again, "time": "1600000000", "mode": "new"}, data[offset:end]); code != 200 {
					t.Fatalf("upload %s at %d, again %q: %s", name, offset, again, answer)
				}
			}
		}
	}
	started := time.Now()
	upload("/a/nagy.bin", large)
	t.Logf("upload: %v", time.Since(started))
	upload("/a/b/üres", nil)
	upload("/a/kicsi.txt", []byte("alma körte"))
	started = time.Now()
	if code, data := ask(t, map[string]string{"action": "download", "path": base + "/a/nagy.bin"}, nil); code != 200 || !bytes.Equal(data, large) {
		t.Fatalf("download: %d, %d bytes", code, len(data))
	}
	t.Logf("download: %v", time.Since(started))
	for _, offset := range []int{0, 1, 65536, 5_000_001, len(large) - 7} {
		code, data := ask(t, map[string]string{"action": "read", "path": base + "/a/nagy.bin", "offset": strconv.Itoa(offset), "length": "100000"}, nil)
		if code != 200 || !bytes.Equal(data, large[offset:min(len(large), offset+100000)]) {
			t.Fatalf("read at %d: %d, %d bytes", offset, code, len(data))
		}
	}
	items := map[string]map[string]any{}
	for _, item := range call(t, map[string]string{"action": "list", "path": base + "/a"})["items"].([]any) {
		items[item.(map[string]any)["name"].(string)] = item.(map[string]any)
	}
	if items["nagy.bin"]["size"] != float64(len(large)) || items["nagy.bin"]["time"] != 1600000000.0 || items["b"]["dir"] != true || items["b"]["size"] != 0.0 || len(items) != 4 {
		t.Fatalf("list: %v", items)
	}
	if code, data := ask(t, map[string]string{"action": "save", "path": base + "/a/kicsi.txt", "time": "1600000000", "size": "11"}, []byte("más")); code != 200 || strings.Contains(string(data), "changed") {
		t.Fatalf("save: %s", data)
	}
	if last := work(t, "copy", base, []string{"a"}, base+"/másolat", "ask"); last["done"] != true {
		t.Fatalf("copy: %v", last)
	}
	if last := work(t, "move", base+"/a", []string{"kicsi.txt"}, base+"/a/KICSI.txt", "ask"); last["done"] != true {
		t.Fatalf("upper case: %v", last)
	}
	if last := work(t, "move", base+"/másolat", []string{"b"}, base+"/másolat/B", "ask"); last["done"] != true {
		t.Fatalf("a directory in upper case: %v", last)
	}
	if last := work(t, "move", base+"/a", []string{"nagy.bin"}, base+"/másolat/", "overwrite"); last["done"] != true {
		t.Fatalf("overwrite: %v", last)
	}
	for name, want := range map[string]bool{"/a/nagy.bin": false, "/a/KICSI.txt": true, "/másolat/B/üres": true, "/másolat/nagy.bin": true, "/nincs": false} {
		if stat := call(t, map[string]string{"action": "stat", "path": base + name}); stat["exists"] != want {
			t.Fatalf("%s: %v", name, stat)
		}
	}
	names := []string{}
	for _, item := range call(t, map[string]string{"action": "list", "path": base + "/a"})["items"].([]any) {
		names = append(names, item.(map[string]any)["name"].(string))
	}
	if !strings.Contains(strings.Join(names, " "), "KICSI.txt") {
		t.Fatalf("the name stayed: %v", names)
	}
	if _, data := ask(t, map[string]string{"action": "read", "path": base + "/a/KICSI.txt", "offset": "0", "length": "100"}, nil); string(data) != "más" {
		t.Fatalf("saved: %q", data)
	}
	if code, data := ask(t, map[string]string{"action": "list", "path": base + "/nincs"}, nil); code != 400 || !strings.Contains(string(data), "Directory not found") {
		t.Fatalf("missing: %s", data)
	}
	leaving := call(t, map[string]string{"action": "scan", "path": folder, "data": `["árvíz 'tűrő' $(id)"]`})["items"].([]any)
	slices.Reverse(leaving) // mint a Commander: a tartalom a mappája előtt
	data, _ := json.Marshal(leaving)
	if code, answer := ask(t, map[string]string{"action": "delete", "data": string(data)}, nil); code != 200 || !strings.Contains(string(answer), `"done":true`) {
		t.Fatalf("delete: %s", answer)
	}
	if stat := call(t, map[string]string{"action": "stat", "path": base}); stat["exists"] != false {
		t.Fatal("it is still there")
	}
	list, _ := json.Marshal([]string{folder})
	if _, sizes := ask(t, map[string]string{"action": "sizes", "data": string(list)}, nil); !strings.Contains(string(sizes), `"done":true`) {
		t.Fatalf("sizes: %s", sizes)
	}
}
