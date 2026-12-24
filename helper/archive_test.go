package main

import (
	"archive/tar"
	"archive/zip"
	"bytes"
	"compress/gzip"
	"encoding/base64"
	"encoding/json"
	"fmt"
	"io"
	"math/rand"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"sort"
	"strings"
	"testing"
	"time"
)

// needs: külső program a mintafájlhoz; ha nincs, a teszt kimarad.
func needs(t *testing.T, program string) {
	t.Helper()
	if _, err := exec.LookPath(program); err != nil {
		t.Skip(program + " is not installed")
	}
}

func run(t *testing.T, dir, program string, arguments ...string) string {
	t.Helper()
	command := exec.Command(program, arguments...)
	command.Dir = dir
	output, err := command.CombinedOutput()
	if err != nil {
		t.Fatalf("%s %v: %v\n%s", program, arguments, err, output)
	}
	return string(output)
}

var archiveStamp = time.Date(2024, 3, 5, 12, 30, 44, 0, time.UTC)

// sampleFolder: a próbák közös tartalma: magyar nevek, link, üres mappa, nagyobb fájl.
func sampleFolder(t *testing.T) (string, map[string]string) {
	t.Helper()
	big := make([]byte, 3<<20)
	rand.New(rand.NewSource(1)).Read(big[:1<<20]) // a többi nulla, hogy tömöríteni is legyen mit
	files := map[string]string{
		"egy.txt": "első\n", "alma/körte.txt": "gyümölcs", "alma/mély/ő.bin": string(big), "alma/z.txt": "z", "üres.txt": "",
	}
	root := t.TempDir()
	for name, content := range files {
		path := filepath.Join(root, "s", name)
		must(t, os.MkdirAll(filepath.Dir(path), 0o755))
		must(t, os.WriteFile(path, []byte(content), 0o640))
		must(t, os.Chtimes(path, archiveStamp, archiveStamp))
	}
	must(t, os.MkdirAll(filepath.Join(root, "s", "semmi"), 0o755))
	if runtime.GOOS != "windows" {
		must(t, os.Symlink("alma/körte.txt", filepath.Join(root, "s", "link")))
	}
	return root, files
}

func names(t *testing.T, path string) string {
	t.Helper()
	result := []string{}
	for _, raw := range call(t, map[string]string{"action": "list", "path": path})["items"].([]any) {
		item := raw.(map[string]any)
		name := item["name"].(string)
		if item["dir"] == true && name != ".." {
			name += "/"
		}
		result = append(result, name)
	}
	sort.Strings(result)
	return strings.Join(result, " ")
}

func done(t *testing.T, last map[string]any) {
	t.Helper()
	if last["done"] != true {
		t.Fatalf("not done: %v", last)
	}
}

func content(t *testing.T, path string) string {
	t.Helper()
	code, data := ask(t, map[string]string{"action": "download", "path": path}, nil)
	if code != 200 {
		t.Fatalf("%s: %s", path, data)
	}
	return string(data)
}

// checkSample: az archívum megnyitva, darabonként olvasva és kimásolva is az eredetit adja.
func checkSample(t *testing.T, archive string, files map[string]string, links bool) {
	t.Helper()
	base := toClient(archive)
	want := ".. alma/ egy.txt link semmi/ üres.txt"
	if !links {
		want = strings.Replace(want, " link", "", 1)
	}
	if found := names(t, base); found != want {
		t.Fatalf("%s: %s", archive, found)
	}
	for name, text := range files {
		if found := content(t, base+"/"+name); found != text {
			t.Fatalf("%s: %s: %d bytes instead of %d", archive, name, len(found), len(text))
		}
	}
	big := files["alma/mély/ő.bin"]
	for _, offset := range []int{1 << 20, 500, len(big) - 10} { // a nézőke visszafelé is lépked
		_, data := ask(t, map[string]string{"action": "read", "path": base + "/alma/mély/ő.bin", "offset": fmt.Sprint(offset), "length": "1000"}, nil)
		if string(data) != big[offset:min(len(big), offset+1000)] {
			t.Fatalf("%s: wrong part at %d", archive, offset)
		}
	}
	target := t.TempDir()
	list := []string{"alma", "egy.txt", "semmi", "üres.txt"}
	if links {
		list = append(list, "link")
	}
	done(t, work(t, "copy", base, list, toClient(target)+"/", "ask"))
	for name, text := range files {
		expect(t, filepath.Join(target, name), text)
	}
	if info, err := os.Stat(filepath.Join(target, "semmi")); err != nil || !info.IsDir() {
		t.Fatalf("%s: the empty directory is missing", archive)
	}
	if link, err := os.Readlink(filepath.Join(target, "link")); links && link != "alma/körte.txt" {
		t.Fatalf("%s: link: %s %v", archive, link, err)
	}
	if info, _ := os.Stat(filepath.Join(target, "egy.txt")); info.ModTime().Unix()-archiveStamp.Unix() > 2 || info.ModTime().Before(archiveStamp.Add(-2*time.Second)) {
		t.Fatalf("%s: time %v", archive, info.ModTime())
	}
	needle := base64.StdEncoding.EncodeToString([]byte("GYÜMÖLCS"[:3]))
	_, answer := ask(t, map[string]string{"action": "findfiles", "path": base, "mask": "*.txt", "text": needle}, nil)
	if !strings.Contains(string(answer), "/alma/körte.txt") || !strings.Contains(string(answer), `"done":true`) {
		t.Fatalf("%s: find: %s", archive, answer)
	}
}

func TestArchiveReading(t *testing.T) {
	setup(t)
	for _, sample := range []struct {
		file, program string
		arguments     []string
	}{
		{"a.tar", "tar", []string{"-cf", "../a.tar", "."}},
		{"a.tar.gz", "tar", []string{"-czf", "../a.tar.gz", "."}},
		{"a.tbz2", "tar", []string{"-cjf", "../a.tbz2", "."}},
		{"a.tar.xz", "tar", []string{"-cJf", "../a.tar.xz", "."}},
		{"a.tar.zst", "tar", []string{"--zstd", "-cf", "../a.tar.zst", "."}},
		{"a.zip", "zip", []string{"-qry", "../a.zip", "."}},
		{"a.7z", "7z", []string{"a", "-bd", "-snl", "../a.7z", "."}},
		{"rr.iso", "genisoimage", []string{"-quiet", "-R", "-o", "../rr.iso", "."}},
		{"joliet.iso", "genisoimage", []string{"-quiet", "-J", "-input-charset", "utf-8", "-o", "../joliet.iso", "."}},
	} {
		t.Run(sample.file, func(t *testing.T) {
			needs(t, sample.program)
			root, files := sampleFolder(t)
			run(t, filepath.Join(root, "s"), sample.program, sample.arguments...)
			checkSample(t, filepath.Join(root, sample.file), files, sample.file != "joliet.iso")
		})
	}
}

func TestRar(t *testing.T) {
	setup(t)
	where, _ := filepath.Abs("testdata")
	base := toClient(where)
	if found := names(t, base+"/rar.rar"); found != ".. test.txt testdir/ testemptydir/ testlink" {
		t.Fatal(found)
	}
	if text := content(t, base+"/rar.rar/test.txt"); text != "test text document\r\n" {
		t.Fatalf("%q", text)
	}
	if text := content(t, base+"/rar.rar/testlink"); text != "test text document\r\n" {
		t.Fatalf("link: %q", text)
	}
	target := t.TempDir()
	done(t, work(t, "copy", base+"/rar5_multiple_files_solid.rar", []string{"test4.bin", "test2.bin", "test1.bin"}, toClient(target)+"/", "ask"))
	for _, name := range []string{"test1.bin", "test2.bin", "test4.bin"} {
		if info, err := os.Stat(filepath.Join(target, name)); err != nil || info.Size() != 4096 {
			t.Fatalf("%s: %v", name, err)
		}
	}
	if code, answer := ask(t, map[string]string{"action": "scan", "path": base + "/rar.rar", "data": `["test.txt"]`, "target": toClient(target) + "/", "move": "1"}, nil); archiver("rar") == "" && (code != 400 || !strings.Contains(string(answer), "WinRAR")) {
		t.Fatalf("moving out of a rar: %s", answer)
	}
	code, answer := ask(t, map[string]string{"action": "download", "path": base + "/rar_encryption_data.rar/foo.txt"}, nil)
	if code != 428 || !strings.Contains(string(answer), "password") {
		t.Fatalf("encrypted: %d %s", code, answer)
	}
}

func TestSingleFile(t *testing.T) {
	setup(t)
	root := t.TempDir()
	var packed bytes.Buffer
	writer := gzip.NewWriter(&packed)
	_, _ = writer.Write([]byte("napló"))
	_ = writer.Close()
	must(t, os.WriteFile(filepath.Join(root, "napló.log.gz"), packed.Bytes(), 0o644))
	base := toClient(root) + "/napló.log.gz"
	if found := names(t, base); found != ".. napló.log" {
		t.Fatal(found)
	}
	if text := content(t, base+"/napló.log"); text != "napló" {
		t.Fatal(text)
	}
	must(t, os.WriteFile(filepath.Join(root, "rossz.zip"), []byte("ez nem zip"), 0o644))
	if code, answer := ask(t, map[string]string{"action": "list", "path": toClient(root) + "/rossz.zip"}, nil); code != 400 {
		t.Fatalf("%s", answer)
	}
	must(t, os.Mkdir(filepath.Join(root, "mappa.zip"), 0o755)) // egy mappát is hívhatnak így
	if found := names(t, toClient(root)+"/mappa.zip"); found != ".." {
		t.Fatal(found)
	}
}

// verify: a kész archívumot a rendszer saját programja is hibátlannak látja, és azt bontja ki, amit várunk.
func verify(t *testing.T, archive string, want map[string]string) {
	t.Helper()
	target := t.TempDir()
	if strings.HasSuffix(archive, ".zip") {
		if _, err := exec.LookPath("7z"); err != nil {
			return
		}
		run(t, target, "7z", "t", archive)
		run(t, target, "7z", "x", "-bd", archive)
	} else {
		run(t, target, "tar", "-xf", archive)
	}
	found := map[string]string{}
	_ = filepath.Walk(target, func(path string, info os.FileInfo, err error) error {
		relative, _ := filepath.Rel(target, path)
		if info.Mode().IsRegular() {
			data, _ := os.ReadFile(path)
			found[relative] = string(data)
		} else if info.IsDir() && relative != "." {
			if entries, _ := os.ReadDir(path); len(entries) == 0 {
				found[relative+"/"] = ""
			}
		}
		return nil
	})
	for name, text := range want {
		if got, exists := found[name]; !exists || got != text {
			t.Fatalf("%s: %s: %v, %d bytes instead of %d", archive, name, exists, len(got), len(text))
		}
	}
	for name := range found {
		if _, expected := want[name]; !expected {
			t.Fatalf("%s: unexpected %s", archive, name)
		}
	}
}

func leftovers(t *testing.T, root string) {
	t.Helper()
	if found, _ := filepath.Glob(filepath.Join(root, ".commander-*")); len(found) > 0 {
		t.Fatalf("left behind: %v", found)
	}
}

func TestArchiveWriting(t *testing.T) {
	if runtime.GOOS == "windows" {
		t.Skip("needs tar")
	}
	setup(t)
	for _, name := range []string{"új.zip", "új.tar", "új.tar.gz", "új.tar.xz", "új.tzst"} {
		t.Run(name, func(t *testing.T) {
			root, files := sampleFolder(t)
			base, archive := toClient(root), filepath.Join(root, name)
			inside := base + "/" + name
			// Új archívum: a cél még nem létezik.
			done(t, work(t, "copy", base+"/s", []string{"alma", "egy.txt", "semmi", "üres.txt"}, inside+"/", "ask"))
			want := map[string]string{"semmi/": ""}
			for path, text := range files {
				want[path] = text
			}
			verify(t, archive, want)
			leftovers(t, root)

			// Ütközés: kérdez, addig nem írja felül.
			must(t, os.WriteFile(filepath.Join(root, "s", "egy.txt"), []byte("új első"), 0o644))
			if last := work(t, "copy", base+"/s", []string{"egy.txt"}, inside+"/", "ask"); last["exists"] != true {
				t.Fatalf("%v", last)
			}
			verify(t, archive, want)
			done(t, work(t, "copy", base+"/s", []string{"egy.txt"}, inside+"/", "overwrite"))
			want["egy.txt"] = "új első"
			done(t, work(t, "copy", base+"/s/alma", []string{"z.txt"}, inside+"/egy.txt", "append"))
			want["egy.txt"] = "új elsőz"
			verify(t, archive, want)

			// Áthelyezés az archívumon belül, be és ki.
			done(t, work(t, "move", inside, []string{"alma"}, inside+"/szilva", "ask"))
			for path, text := range files {
				if rest, found := strings.CutPrefix(path, "alma/"); found {
					delete(want, path)
					want["szilva/"+rest] = text
				}
			}
			verify(t, archive, want)
			must(t, os.WriteFile(filepath.Join(root, "s", "be.txt"), []byte("be"), 0o644))
			done(t, work(t, "move", base+"/s", []string{"be.txt"}, inside+"/szilva/", "ask"))
			want["szilva/be.txt"] = "be"
			if _, err := os.Stat(filepath.Join(root, "s", "be.txt")); err == nil {
				t.Fatal("the original is still there")
			}
			done(t, work(t, "move", inside, []string{"szilva"}, base+"/ki/", "ask"))
			for path, text := range want {
				if strings.HasPrefix(path, "szilva/") {
					expect(t, filepath.Join(root, "ki", path), text)
					delete(want, path)
				}
			}
			verify(t, archive, want)

			// Mappa, törlés, szerkesztés, jogok.
			call(t, map[string]string{"action": "mkdir", "path": inside, "name": "x/y"})
			want["x/y/"] = ""
			done(t, work(t, "delete", inside, []string{"semmi"}, "", ""))
			delete(want, "semmi/")
			state := call(t, map[string]string{"action": "stat", "path": inside + "/egy.txt"})
			code, answer := ask(t, map[string]string{"action": "save", "path": inside + "/egy.txt", "time": fmt.Sprintf("%.0f", state["time"]), "size": fmt.Sprintf("%.0f", state["size"])}, []byte("szerkesztve"))
			if code != 200 || strings.Contains(string(answer), "changed") {
				t.Fatalf("save: %s", answer)
			}
			want["egy.txt"] = "szerkesztve"
			var saved map[string]float64
			_ = json.Unmarshal(answer, &saved)
			if again := call(t, map[string]string{"action": "stat", "path": inside + "/egy.txt"}); again["time"] != saved["time"] || again["size"] != saved["size"] {
				t.Fatalf("the saved state differs: %v, %v", saved, again)
			}
			call(t, map[string]string{"action": "attributes", "path": inside, "data": `["egy.txt"]`, "set": fmt.Sprint(0o700), "clear": fmt.Sprint(0o077), "time": fmt.Sprint(archiveStamp.Unix())})
			for _, raw := range call(t, map[string]string{"action": "list", "path": inside})["items"].([]any) {
				if item := raw.(map[string]any); item["name"] == "egy.txt" && (item["mode"] != float64(0o700) || item["time"] != float64(archiveStamp.Unix())) {
					t.Fatalf("attributes: %v", item)
				}
			}
			verify(t, archive, want)
			leftovers(t, root)

			// Önmagába nem kerülhet, és a megszakítás nem árt neki.
			for _, action := range []string{"", "1"} {
				if code, _ := ask(t, map[string]string{"action": "scan", "path": base, "data": fmt.Sprintf(`["%s"]`, name), "target": inside + "/", "move": action}, nil); code != 400 {
					t.Fatal("an archive was copied into itself")
				}
			}
		})
	}
}

func TestStaging(t *testing.T) {
	setup(t)
	root := t.TempDir()
	base := toClient(root)
	staged := base + "/.commander-pack-0123456789abcdef01234567"
	for name, text := range map[string]string{"a.txt": "a", "mappa/b.txt": "b"} {
		if code, answer := ask(t, map[string]string{"action": "upload", "path": staged + "/" + name, "token": "0123456789abcdef", "offset": "0", "mode": "new", "last": "1"}, []byte(text)); code != 200 {
			t.Fatalf("%s", answer)
		}
	}
	state := call(t, map[string]string{"action": "stat", "path": base + "/cs.zip/a.txt"})
	if state["exists"] != false || state["archive"] != nil {
		t.Fatalf("a missing archive for reading: %v", state)
	}
	state = call(t, map[string]string{"action": "stat", "path": base + "/cs.zip/a.txt", "target": "1"})
	if state["archive"] != base+"/cs.zip" || state["inner"] != "/a.txt" || state["readonly"] != "" {
		t.Fatalf("%v", state)
	}
	_, answer := ask(t, map[string]string{"action": "pack", "path": base + "/cs.zip", "staged": staged}, nil)
	if !strings.Contains(string(answer), `"done":true`) {
		t.Fatalf("%s", answer)
	}
	if content(t, base+"/cs.zip/mappa/b.txt") != "b" || content(t, base+"/cs.zip/a.txt") != "a" {
		t.Fatal("wrong content")
	}
	leftovers(t, root)
	if code, _ := ask(t, map[string]string{"action": "unstage", "staged": base}, nil); code != 400 {
		t.Fatal("any folder could be deleted")
	}
}

// A veszélyes és szokatlan archívumok.
func TestStrangeArchives(t *testing.T) {
	setup(t)
	root := t.TempDir()
	base := toClient(root)
	write := func(name string, headers []tar.Header) {
		var data bytes.Buffer
		writer := tar.NewWriter(&data)
		for _, header := range headers {
			text := "tartalom:" + header.Name
			if header.Typeflag == tar.TypeReg {
				header.Size = int64(len(text))
			}
			header.Mode = 0o644
			must(t, writer.WriteHeader(&header))
			if header.Typeflag == tar.TypeReg {
				_, _ = io.WriteString(writer, text)
			}
		}
		must(t, writer.Close())
		must(t, os.WriteFile(filepath.Join(root, name), data.Bytes(), 0o644))
	}
	write("rossz.tar", []tar.Header{
		{Typeflag: tar.TypeReg, Name: "../../ki.txt"}, {Typeflag: tar.TypeReg, Name: "/abs.txt"},
		{Typeflag: tar.TypeSymlink, Name: "csapda", Linkname: root + "/kint"}, {Typeflag: tar.TypeReg, Name: "csapda/f.txt"},
		{Typeflag: tar.TypeSymlink, Name: "kor", Linkname: "kor"}, {Typeflag: tar.TypeReg, Name: "kétszer"}, {Typeflag: tar.TypeReg, Name: "kétszer"},
	})
	must(t, os.Mkdir(filepath.Join(root, "kint"), 0o755))
	if found := names(t, base+"/rossz.tar"); found != ".. abs.txt csapda/ ki.txt kor kétszer" {
		t.Fatal(found)
	}
	target := filepath.Join(root, "x", "y", "z")
	must(t, os.MkdirAll(target, 0o755))
	done(t, work(t, "copy", base+"/rossz.tar", []string{"abs.txt", "csapda", "ki.txt", "kor", "kétszer"}, toClient(target)+"/", "ask"))
	expect(t, filepath.Join(target, "ki.txt"), "tartalom:../../ki.txt")
	expect(t, filepath.Join(target, "csapda", "f.txt"), "tartalom:csapda/f.txt")
	if entries, _ := os.ReadDir(filepath.Join(root, "kint")); len(entries) > 0 {
		t.Fatal("a file escaped through a link")
	}

	// Kemény linkek: ha az első nevet törlik, a tartalom a másodikon marad meg.
	write("kemény.tar", []tar.Header{
		{Typeflag: tar.TypeReg, Name: "első"}, {Typeflag: tar.TypeLink, Name: "második", Linkname: "első"}, {Typeflag: tar.TypeLink, Name: "harmadik", Linkname: "első"},
	})
	if content(t, base+"/kemény.tar/harmadik") != "tartalom:első" {
		t.Fatal("hard link")
	}
	done(t, work(t, "delete", base+"/kemény.tar", []string{"első"}, "", ""))
	if content(t, base+"/kemény.tar/második") != "tartalom:első" || content(t, base+"/kemény.tar/harmadik") != "tartalom:első" {
		t.Fatal("the content was lost with the first name")
	}
	if runtime.GOOS != "windows" {
		verify(t, filepath.Join(root, "kemény.tar"), map[string]string{"második": "tartalom:első", "harmadik": "tartalom:első"})
	}

	// Archívum az archívumban: olvasni lehet, írni nem.
	must(t, os.Rename(filepath.Join(root, "kemény.tar"), filepath.Join(root, "belső.tar")))
	done(t, work(t, "copy", base, []string{"belső.tar"}, base+"/külső.zip/", "ask"))
	if content(t, base+"/külső.zip/belső.tar/második") != "tartalom:első" {
		t.Fatal("nested")
	}
	if code, answer := ask(t, map[string]string{"action": "mkdir", "path": base + "/külső.zip/belső.tar", "name": "m"}, nil); code != 400 || !strings.Contains(string(answer), "inside another") {
		t.Fatalf("%s", answer)
	}

	// Régi zip: DOS-os kódlap, \ elválasztó.
	var data bytes.Buffer
	writer := zip.NewWriter(&data)
	for _, name := range []string{"\xa0rv\xa1z.txt", `m\n.txt`} {
		file, err := writer.CreateHeader(&zip.FileHeader{Name: name, NonUTF8: true})
		must(t, err)
		_, _ = io.WriteString(file, "régi")
	}
	must(t, writer.Close())
	must(t, os.WriteFile(filepath.Join(root, "régi.zip"), data.Bytes(), 0o644))
	if found := names(t, base+"/régi.zip"); found != ".. m/ árvíz.txt" {
		t.Fatal(found)
	}
	call(t, map[string]string{"action": "mkdir", "path": base + "/régi.zip", "name": "új"})
	if content(t, base+"/régi.zip/árvíz.txt") != "régi" || content(t, base+"/régi.zip/m/n.txt") != "régi" {
		t.Fatal("rewritten names")
	}

	// Sérült archívumnál a régi fájl marad.
	whole, _ := os.ReadFile(filepath.Join(root, "rossz.tar"))
	var packed bytes.Buffer
	gz := gzip.NewWriter(&packed)
	_, _ = gz.Write(whole)
	_ = gz.Close()
	broken := packed.Bytes()[:packed.Len()/2]
	must(t, os.WriteFile(filepath.Join(root, "csonka.tgz"), broken, 0o644))
	if code, _ := ask(t, map[string]string{"action": "mkdir", "path": base + "/csonka.tgz", "name": "m"}, nil); code != 400 {
		t.Fatal("a damaged archive was rewritten")
	}
	expect(t, filepath.Join(root, "csonka.tgz"), string(broken))
	leftovers(t, root)
}

// Archívum egy SFTP-kiszolgálón: olvasás, módosítás, új készítése.
func TestRemoteArchive(t *testing.T) {
	setup(t)
	server := startServer(t, "", nil)
	addSite(t, site{Name: "work", Host: "127.0.0.1", Port: server.port, User: "anna"}, "")
	acceptKey(t)
	connect(t, map[string]string{"password": testPassword})
	root, files := sampleFolder(t)
	base := "net:work" + filepath.ToSlash(root)
	for _, name := range []string{"t.zip", "t.tgz"} {
		done(t, work(t, "copy", base+"/s", []string{"alma", "egy.txt"}, base+"/"+name+"/", "ask"))
		if content(t, base+"/"+name+"/alma/mély/ő.bin") != files["alma/mély/ő.bin"] {
			t.Fatal(name)
		}
		done(t, work(t, "delete", base+"/"+name, []string{"egy.txt"}, "", ""))
		if found := names(t, base+"/"+name); found != ".. alma/" {
			t.Fatal(found)
		}
	}
	leftovers(t, root)
}
