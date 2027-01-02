package main

// A Commander kérései, ugyanazokkal a nevekkel és válaszokkal, mint a szerver api.php-jében.

import (
	"bytes"
	"encoding/base64"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"os"
	"slices"
	"sort"
	"strconv"
	"strings"
	"sync"
	"time"
)

const (
	readLimit  = 1 << 20
	editLimit  = 30 << 20
	imageLimit = 64 << 20
	foundLimit = 5000
)

// serverMode: a szerver fájljait adjuk (server.go), nem a böngésző gépéét; az útvonalak előtag nélküliek.
var serverMode bool

// request: egy kérés paraméterei.
type request struct {
	r        *http.Request
	w        http.ResponseWriter
	archives *archiveSession
}

func (q request) param(name string) (string, error) {
	value := q.r.FormValue(name)
	if strings.ContainsRune(value, 0) {
		return "", fail("Invalid parameter: " + name)
	}
	return value, nil
}

func (q request) text(name string) string {
	value, _ := q.param(name)
	return value
}

func (q request) number(name string) int64 {
	value, _ := strconv.ParseInt(q.text(name), 10, 64)
	return value
}

// path: a paraméter útvonala: melyik fájlrendszeren, és annak a saját alakjában.
func (q request) path(name string) (filesystem, string, error) {
	value, err := q.param(name)
	if err != nil {
		return nil, "", err
	}
	return q.archives.resolve(value, asFile)
}

// folder: mint a path, de ha az útvonal egy tömörített fájl, akkor a tartalma.
func (q request) folder(name string) (filesystem, string, error) {
	value, err := q.param(name)
	if err != nil {
		return nil, "", err
	}
	fs, path, err := q.archives.resolve(value, asFolder)
	if err == nil && path == "" {
		return nil, "", errNoDrive
	}
	return fs, path, err
}

// list: a data paraméter JSON-listája.
func (q request) list(into any) error {
	data := q.text("data")
	if err := json.Unmarshal([]byte(data), into); err != nil {
		return fail("Invalid parameter: data")
	}
	return nil
}

func handleAPI(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost {
		writeJSON(w, http.StatusMethodNotAllowed, map[string]string{"error": "Use POST"})
		return
	}
	if strings.HasPrefix(r.Header.Get("Content-Type"), "application/octet-stream") {
		r.Body = http.MaxBytesReader(w, r.Body, 64<<20)
	} else {
		r.Body = http.MaxBytesReader(w, r.Body, 32<<20)
	}
	q := request{r, w, newArchiveSession(r.Context())}
	q.archives.passwords = readPasswords(r.Header.Get(passwordHeader))
	defer q.archives.close()
	result, err := dispatch(q)
	if err == nil {
		err = q.archives.commit(nil) // a hosszú műveletek már kiírták
	}
	var login loginError
	if errors.As(err, &login) {
		writeJSON(w, http.StatusPreconditionRequired, map[string]string{"error": login.Error(), "login": login.site})
		return
	}
	var locked passwordError
	if errors.As(err, &locked) {
		writeJSON(w, http.StatusPreconditionRequired, map[string]any{"error": locked.Error(), "password": locked.label, "wrong": locked.wrong})
		return
	}
	if err != nil {
		writeJSON(w, http.StatusBadRequest, map[string]any{"error": explain(err), "lost": connectionLost(err), "permit": permitHelpsRequest(q, err)})
		return
	}
	if result != nil { // a nil már elküldte a saját válaszát
		writeJSON(w, http.StatusOK, result)
	}
}

func dispatch(q request) (any, error) {
	if elevated != "" {
		if !slices.Contains(permitActions[elevated], q.text("action")) {
			return nil, fail("Unknown action")
		}
	} else if !serverMode {
		if result, found, err := permitAction(q); found {
			return result, err
		}
		if result, found, err := networkAction(q); found {
			return result, err
		}
		if result, found, err := updateAction(q); found {
			return result, err
		}
		if result, found, err := clipboardAction(q); found {
			return result, err
		}
		if result, found, err := phoneAction(q); found {
			return result, err
		}
	}
	switch q.text("action") {
	case "list":
		return listAction(q)
	case "info":
		return infoAction(q)
	case "drives":
		return map[string]any{"drives": drives()}, nil
	case "stat":
		want := asFile
		if q.text("target") == "1" {
			want = asTarget
		}
		fs, path, err := q.archives.resolve(q.text("path"), want)
		if err != nil {
			return nil, err
		}
		if _, local := fs.(localFiles); local {
			if _, err := fs.Lstat(path); permitHelps(err) {
				return nil, err // ne higgye a Commander, hogy nincs ott semmi
			}
		}
		return statPath(fs, path), nil
	case "bulk":
		return nil, bulkAction(q)
	case "pack":
		return nil, packAction(q)
	case "unstage":
		fs, path, err := stagingFolder(q)
		if err != nil {
			return nil, err
		}
		removeAll(fs, path)
		return map[string]bool{"removed": true}, nil
	case "download":
		return nil, download(q)
	case "upload":
		return upload(q)
	case "uploadabort":
		fs, path, err := q.path("path")
		if err != nil {
			return nil, err
		}
		temporary, err := uploadTemporary(fs, path, q.text("token"))
		if err != nil {
			return nil, err
		}
		return map[string]bool{"removed": fs.Remove(temporary) == nil}, nil
	case "mkdirs":
		fs, path, err := q.path("path")
		if err != nil {
			return nil, err
		}
		return ensureDirectory(fs, path)
	case "remove":
		fs, path, err := q.path("path")
		if err != nil {
			return nil, err
		}
		return removePath(fs, path, q.text("emptied") == "1")
	case "mkdir":
		return makeDirectory(q)
	case "read":
		return nil, readPart(q)
	case "find":
		return findAction(q)
	case "text":
		return nil, textAction(q)
	case "image":
		return nil, sendImage(q)
	case "media":
		return mediaAction(q)
	case "load":
		return nil, loadFile(q)
	case "save":
		return saveAction(q)
	case "attributes":
		return attributesAction(q)
	case "scan":
		return scanAction(q)
	case "copy", "move", "delete":
		return nil, processAction(q)
	case "trash", "trashrestore", "trashpurge":
		return nil, trashAction(q)
	case "trashlist":
		return trashListAction()
	case "sizes":
		return nil, sizesAction(q)
	case "tree":
		return nil, treeAction(q)
	case "digests":
		return nil, digestsAction(q, chainedSum)
	case "checksums":
		return nil, digestsAction(q, plainSum)
	case "duplicates":
		return nil, duplicatesAction(q)
	case "findfiles":
		return nil, findFilesAction(q)
	case "run", "stop", "open", "memory", "label":
		if serverMode { // a szerveren az api.php dolga, címkéje pedig nincs
			return nil, fail("Unknown action")
		}
		switch q.text("action") {
		case "label":
			return labelAction(q)
		case "memory":
			return memoryAction()
		case "stop":
			return stopAction(q)
		case "open":
			return openAction(q)
		}
		return nil, runAction(q)
	}
	return nil, fail("Unknown action")
}

// ------------------------------------------------------------------ Mappák és meghajtók

type listItem struct {
	Name string  `json:"name"`
	Dir  bool    `json:"dir"`
	Size int64   `json:"size"`
	Time float64 `json:"time"`
	Mode uint32  `json:"mode"`
	// "felhasználó:csoport"; üres, ha nem tudni.
	Owner string `json:"owner,omitempty"`
	// A Windows attribútumai (írásvédett, rejtett, rendszer, archiválandó); másutt nincs.
	Attributes *uint32 `json:"attributes,omitempty"`
}

func listAction(q request) (any, error) {
	value, err := q.param("path")
	if err != nil {
		return nil, err
	}
	fs, path, err := q.archives.resolve(value, asFolder)
	if err != nil {
		return nil, err
	}
	items := []listItem{}
	if path == "" { // Windows: a meghajtók
		for _, drive := range drives() {
			items = append(items, listItem{Name: strings.TrimPrefix(drive.Path, prefix+"/"), Dir: true, Mode: 0o755})
		}
		return map[string]any{"items": items}, nil
	}
	info, err := fs.Stat(path)
	if err != nil {
		if errors.Is(err, os.ErrNotExist) {
			return nil, fail("Directory not found")
		}
		return nil, err
	}
	if !info.IsDir() {
		return nil, fail("Not a directory")
	}
	entries, err := fs.ReadDir(path)
	if errors.Is(err, os.ErrPermission) {
		return nil, apiError{message: "Access denied", cause: err}
	} else if err != nil {
		return nil, err
	}
	_, archived := fs.(*archiveFiles)
	if remoteRoot := strings.HasPrefix(value, networkPrefix) && path == "/" && !archived; !remoteRoot && !isRootPath(value) {
		items = append(items, listItem{Name: "..", Dir: true, Time: float64(info.ModTime().Unix()), Mode: uint32(info.Mode().Perm()), Owner: ownerOf(fs, info)})
	}
	for _, info := range fs.follow(path, entries) {
		item := listItem{Name: info.Name(), Dir: info.IsDir(), Time: float64(info.ModTime().Unix()), Mode: unixMode(info), Owner: ownerOf(fs, info), Attributes: fileAttributes(info)}
		if !item.Dir {
			item.Size = info.Size()
		}
		items = append(items, item)
	}
	if archive, inside := fs.(*archiveFiles); inside {
		return map[string]any{"items": items, "archive": archive.label}, nil
	}
	return map[string]any{"items": items}, nil
}

// unixMode: a jogok a szerver alakjában (Windowson az írásvédett fájl 0444).
func unixMode(info os.FileInfo) uint32 {
	mode := uint32(info.Mode().Perm())
	if info.Mode()&os.ModeSetuid != 0 {
		mode |= 0o4000
	}
	if info.Mode()&os.ModeSetgid != 0 {
		mode |= 0o2000
	}
	if info.Mode()&os.ModeSticky != 0 {
		mode |= 0o1000
	}
	return mode
}

func infoAction(q request) (any, error) {
	value, err := q.param("path")
	if err != nil {
		return nil, err
	}
	fs, path, err := q.archives.resolve(value, asFolder)
	if err != nil {
		return nil, err
	}
	var note any
	if path != "" {
		if file, _, err := openFile(fs, fs.join(path, "dirinfo")); err == nil {
			data, _ := io.ReadAll(io.LimitReader(file, 4096))
			file.Close()
			note = string(data)
		}
	}
	for { // az archívum helye a lemezen
		archive, inside := fs.(*archiveFiles)
		if !inside {
			break
		}
		fs, path = archive.host, archive.host.dir(archive.file)
	}
	if remote, ok := fs.(remoteFiles); ok {
		info := networkInfo(remote, path)
		info["dirinfo"] = note
		return info, nil
	}
	total, free := diskSpace(path)
	memory, memoryFree := memoryInfo()
	mount := mountOf(path)
	host, _ := os.Hostname()
	info := map[string]any{
		"device": mount.Device, "mount": mount.Path, "total": total, "free": free,
		"memory": memory, "memoryFree": memoryFree, "dirinfo": note,
	}
	if !serverMode {
		info["helper"] = host
	}
	return info, nil
}

type drive struct {
	Device string `json:"device"`
	Path   string `json:"path"`
	Type   string `json:"type"`
	Total  uint64 `json:"total"`
	Free   uint64 `json:"free"`
}

// ------------------------------------------------------------------ Átvitel

func statPath(fs filesystem, path string) map[string]any {
	result := pathState(fs, path)
	if archive, inside := fs.(*archiveFiles); inside { // a másolást vezénylő Commander ebből tudja, hogy egyben kell átadni
		result["archive"], result["inner"], result["readonly"] = archive.label, path, ""
		if err := archive.readOnly(); err != nil {
			result["readonly"] = explain(err)
		}
	}
	return result
}

func pathState(fs filesystem, path string) map[string]any {
	info, err := fs.Lstat(path)
	if err != nil {
		return map[string]any{"exists": false, "dir": false, "size": 0, "time": 0}
	}
	dir := leadsToDirectory(fs, path)
	size := int64(0)
	if !dir {
		if target, err := fs.Stat(path); err == nil {
			size = target.Size()
		}
	}
	return map[string]any{"exists": true, "dir": dir, "size": size, "time": info.ModTime().Unix()}
}

func openFile(fs filesystem, path string) (fileHandle, os.FileInfo, error) {
	info, err := fs.Stat(path)
	if err != nil {
		if errors.Is(err, os.ErrNotExist) {
			return nil, nil, fail("File not found")
		}
		return nil, nil, err
	}
	if !info.Mode().IsRegular() {
		return nil, nil, fail("Not a regular file")
	}
	file, err := fs.OpenFile(path, os.O_RDONLY, 0)
	return file, info, err
}

func download(q request) error {
	fs, path, err := q.path("path")
	if err != nil {
		return err
	}
	file, info, err := openFile(fs, path)
	if err != nil {
		return err
	}
	defer file.Close()
	offset := q.number("offset") // megszakadás után innen folytatja
	if offset < 0 || offset > info.Size() {
		return fail("Invalid parameter: offset")
	}
	if offset > 0 {
		if _, err := file.Seek(offset, io.SeekStart); err != nil {
			return err
		}
	}
	// Az első darab még a fejléc előtt: ha nem olvasható (pl. jelszavas archívum), hibát tudjunk válaszolni.
	first := make([]byte, 64<<10)
	count, err := file.Read(first)
	if err != nil && err != io.EOF {
		return err
	}
	header := q.w.Header()
	header.Set("Content-Type", "application/octet-stream")
	header.Set("Content-Length", strconv.FormatInt(info.Size()-offset, 10))
	header.Set("X-File-Time", strconv.FormatInt(info.ModTime().Unix(), 10))
	header.Set("X-File-Offset", strconv.FormatInt(offset, 10))
	q.w.WriteHeader(http.StatusOK)
	if _, err := q.w.Write(first[:count]); err == nil {
		_, _ = io.Copy(q.w, file)
	}
	return nil
}

func uploadTemporary(fs filesystem, path, token string) (string, error) {
	if len(token) < 12 || len(token) > 32 || strings.Trim(token, "0123456789abcdef") != "" {
		return "", fail("Invalid parameter: token")
	}
	return fs.join(fs.dir(path), ".commander-up-"+token), nil
}

// upload: egy darab; átmeneti fájlba gyűlik, és az utolsó darabnál kapja meg a nevét. Az again: ugyanez a darab egyszer
// már elindult, de a böngésző nem kapott rá választ. Lehet, hogy egy része, vagy az egész megérkezett, sőt a fájl már el
// is készült: ez is siker.
func upload(q request) (any, error) {
	fs, path, err := q.path("path")
	if err != nil {
		return nil, err
	}
	if _, inside := fs.(*archiveFiles); inside {
		return nil, fail("Upload into an archive through a staging folder")
	}
	data, err := io.ReadAll(q.r.Body)
	if err != nil {
		return nil, fail("The upload was interrupted")
	}
	dir := fs.dir(path)
	if err := fs.MkdirAll(dir); err != nil {
		return nil, because("Can't create the directory", err)
	}
	if info, err := fs.Lstat(path); err == nil && info.IsDir() {
		return nil, fail("A directory with this name already exists")
	}
	if q.text("mode") == "append" {
		file, err := fs.OpenFile(path, os.O_WRONLY|os.O_APPEND|os.O_CREATE, 0o666)
		if err != nil {
			return nil, err
		}
		defer file.Close()
		if _, err := file.Write(data); err != nil {
			return nil, writeProblem(err)
		}
		info, err := file.Stat()
		if err != nil {
			return nil, writeProblem(err)
		}
		return map[string]int64{"size": info.Size()}, nil
	}

	temporary, err := uploadTemporary(fs, path, q.text("token"))
	if err != nil {
		return nil, err
	}
	offset, last, again := q.number("offset"), q.text("last") == "1", q.text("again") == "1"
	total := offset + int64(len(data))
	if offset == 0 {
		removeAbandonedUploads(fs, dir)
	}
	flags := os.O_WRONLY | os.O_CREATE
	if offset == 0 && !again {
		flags |= os.O_EXCL
	}
	file, err := fs.OpenFile(temporary, flags, 0o600)
	direct := err != nil && onlyInPlace(fs, path, err) // ide nem fér átmeneti fájl, de a meglévő írható
	if direct {
		flags = os.O_WRONLY
		if offset == 0 {
			flags |= os.O_TRUNC
		}
		file, err = fs.OpenFile(path, flags, 0)
	}
	if err != nil {
		return nil, err
	}
	end, err := file.Seek(0, io.SeekEnd)
	if err != nil {
		file.Close()
		return nil, err
	}
	if end != offset && !(again && end > offset && end <= total) {
		file.Close()
		if end == 0 && !direct { // csak most jött létre
			_ = fs.Remove(temporary)
			if again && last && uploadFinished(fs, path, total, q.number("time")) {
				return map[string]int64{"size": total}, nil
			}
		}
		return nil, fail("The upload lost a part") // ami megvan, az marad: egy elkésett kérés ne vigye el a folytatást
	}
	err = func() error {
		defer file.Close()
		if _, ordered := file.(sequential); ordered {
			data = data[end-offset:] // csak a végére tud írni; ami megérkezett, az ott sorban van
		} else if end != offset { // az SFTP egyszerre több darabot ír: a félbeszakadtban lyuk is lehet
			if _, err := file.Seek(offset, io.SeekStart); err != nil {
				return err
			}
		}
		if len(data) > 0 || total == 0 {
			if _, err := file.Write(data); err != nil {
				return writeProblem(err)
			}
		}
		if err := file.Close(); err != nil { // az FTP csak itt igazolja, hogy minden megérkezett
			return writeProblem(err)
		}
		return nil
	}()
	if direct {
		if seconds := q.number("time"); err == nil && last && seconds > 0 {
			_ = fs.Chtimes(path, time.Unix(seconds, 0))
		}
		if err != nil {
			return nil, err
		}
		return map[string]int64{"size": total}, nil
	}
	if err == nil && last {
		mode := os.FileMode(0o644)
		if previous, err := fs.Stat(path); err == nil {
			mode = previous.Mode().Perm() // a lecserélt fájl jogai maradnak
		}
		_ = fs.Chmod(temporary, mode)
		inherit(fs, path, temporary)
		if seconds := q.number("time"); seconds > 0 {
			stamp := time.Unix(seconds, 0)
			_ = fs.Chtimes(temporary, stamp)
		}
		err = fs.Rename(temporary, path)
	}
	if connectionLost(err) {
		return nil, err // innen folytatja
	}
	if err != nil {
		_ = fs.Remove(temporary)
		return nil, err
	}
	return map[string]int64{"size": total}, nil
}

// uploadFinished: a már a helyére került fájl az-e, amelyiknek az utolsó darabja most újra megjött.
func uploadFinished(fs filesystem, path string, size, seconds int64) bool {
	info, err := fs.Stat(path)
	if err != nil || !info.Mode().IsRegular() || info.Size() != size {
		return false
	}
	difference := info.ModTime().Unix() - seconds
	return seconds == 0 || difference >= -2 && difference <= 2
}

// writeProblem: az FTP-kiszolgáló megmondja, mi a baj (pl. betelt a tárhely); különben az általános üzenet.
func writeProblem(err error) error {
	if refused(err) || connectionLost(err) {
		return err
	}
	return fail("The file couldn't be written completely")
}

// uploadsChecked: mikor néztük meg utoljára a mappát; nagy, távoli mappát nem listázunk minden fájl előtt.
var uploadsChecked sync.Map

// uploadKept: a megszakadt feltöltést ennyi ideig lehet folytatni.
const uploadKept = 24 * time.Hour

// removeAbandonedUploads: ami ennyi ideje nem nőtt, azt már nem várjuk.
func removeAbandonedUploads(fs filesystem, dir string) {
	if last, found := uploadsChecked.Load(fs.client(dir)); found && time.Since(last.(time.Time)) < time.Hour {
		return
	}
	uploadsChecked.Store(fs.client(dir), time.Now())
	entries, _ := fs.ReadDir(dir)
	for _, info := range entries {
		if strings.HasPrefix(info.Name(), ".commander-up-") && info.Mode().IsRegular() && time.Since(info.ModTime()) > uploadKept {
			_ = fs.Remove(fs.join(dir, info.Name()))
		}
	}
}

func ensureDirectory(fs filesystem, path string) (any, error) {
	if leadsToDirectory(fs, path) {
		return map[string]string{"path": fs.client(path)}, nil
	}
	if _, err := fs.Lstat(path); err == nil {
		return nil, fail("A file with this name already exists")
	}
	if err := fs.MkdirAll(path); err != nil {
		return nil, err
	}
	return map[string]string{"path": fs.client(path)}, nil
}

func removePath(fs filesystem, path string, emptied bool) (any, error) {
	if emptied {
		entries, err := fs.ReadDir(path)
		if err != nil || len(entries) > 0 {
			return map[string]bool{"removed": false}, nil
		}
	}
	if err := fs.Remove(path); err != nil {
		return nil, err
	}
	return map[string]bool{"removed": true}, nil
}

// makeDirectory: a név lehet a mappához képest, vagy teljes "pc:/" útvonal.
func makeDirectory(q request) (any, error) {
	base := q.text("path")
	name := q.text("name")
	target := name
	if !strings.HasPrefix(name, prefix+"/") && !strings.HasPrefix(name, networkPrefix) {
		target = joinClient(base, strings.ReplaceAll(name, "\\", "/"))
	}
	fs, path, err := q.archives.resolve(target, asFile)
	if err != nil {
		return nil, err
	}
	if _, err := fs.Lstat(path); err == nil {
		return nil, fail("A file or directory with this name already exists")
	}
	if err := fs.MkdirAll(path); err != nil {
		return nil, err
	}
	return map[string]string{"path": fs.client(path)}, nil
}

// ------------------------------------------------------------------ Nézőke, szerkesztő

func readPart(q request) error {
	fs, path, err := q.path("path")
	if err != nil {
		return err
	}
	file, info, err := openFile(fs, path)
	if err != nil {
		return err
	}
	defer file.Close()
	offset, length := q.number("offset"), min(q.number("length"), readLimit)
	if offset < 0 || length < 0 {
		return fail("Invalid parameter: offset")
	}
	size := info.Size()
	var data []byte
	if size == 0 { // a /proc fájljai nulla méretűnek látszanak
		all, _ := io.ReadAll(io.LimitReader(file, readLimit))
		size = int64(len(all))
		if offset < size {
			data = all[offset:min(size, offset+length)]
		}
	} else {
		data = make([]byte, length)
		count, err := file.ReadAt(data, offset)
		if err != nil && err != io.EOF && count <= 0 {
			return err
		}
		data = data[:max(count, 0)]
	}
	q.w.Header().Set("Content-Type", "application/octet-stream")
	q.w.Header().Set("X-File-Size", strconv.FormatInt(size, 10))
	_, _ = q.w.Write(data)
	return nil
}

func findAction(q request) (any, error) {
	fs, path, err := q.path("path")
	if err != nil {
		return nil, err
	}
	needle, _ := base64.StdEncoding.DecodeString(q.text("text"))
	file, _, err := openFile(fs, path)
	if err != nil {
		return nil, err
	}
	defer file.Close()
	offset := q.number("offset")
	found, err := searchFile(file, offset, needle, q.r.Context().Err)
	if err != nil {
		return nil, err
	}
	return map[string]int64{"offset": found}, nil
}

// searchFile: a keresett szöveg első helye offset után, kis- és nagybetűtől függetlenül (ASCII), vagy -1.
func searchFile(file io.ReaderAt, offset int64, needle []byte, stopped func() error) (int64, error) {
	if len(needle) == 0 {
		return offset, nil
	}
	needle = lowerASCII(needle)
	buffer := make([]byte, readLimit)
	tail := []byte{}
	for {
		if err := stopped(); err != nil {
			return -1, err
		}
		count, err := file.ReadAt(buffer, offset)
		if count == 0 {
			if err == io.EOF {
				err = nil
			}
			return -1, err
		}
		data := append(tail, buffer[:count]...)
		if found := bytes.Index(lowerASCII(data), needle); found >= 0 {
			return offset - int64(len(tail)) + int64(found), nil
		}
		keep := min(len(needle)-1, len(data))
		tail = append([]byte{}, data[len(data)-keep:]...)
		offset += int64(count)
		if err != nil {
			return -1, nil
		}
	}
}

func lowerASCII(data []byte) []byte {
	result := make([]byte, len(data))
	for i, char := range data {
		if char >= 'A' && char <= 'Z' {
			char += 32
		}
		result[i] = char
	}
	return result
}

func sendImage(q request) error {
	fs, path, err := q.path("path")
	if err != nil {
		return err
	}
	file, info, err := openFile(fs, path)
	if err != nil {
		return err
	}
	defer file.Close()
	if info.Size() > imageLimit {
		return fail("The image is too large")
	}
	head := make([]byte, 512)
	count, _ := file.Read(head)
	kind := http.DetectContentType(head[:count])
	if strings.HasSuffix(strings.ToLower(path), ".svg") {
		kind = "image/svg+xml"
	}
	if !strings.HasPrefix(kind, "image/") {
		return fail("Not an image")
	}
	_, _ = file.Seek(0, io.SeekStart)
	q.w.Header().Set("Content-Type", kind)
	q.w.Header().Set("Content-Length", strconv.FormatInt(info.Size(), 10))
	_, _ = io.Copy(q.w, file)
	return nil
}

func loadFile(q request) error {
	fs, path, err := q.path("path")
	if err != nil {
		return err
	}
	file, info, err := openFile(fs, path)
	if err != nil {
		return err
	}
	defer file.Close()
	if info.Size() > editLimit {
		return fail("The file is too large")
	}
	data, err := io.ReadAll(file)
	if err != nil {
		return err
	}
	writable := "0"
	if elevated != "look" { // a nézelődés engedélye az íráshoz nem elég
		if probe, err := fs.OpenFile(path, os.O_WRONLY, 0); err == nil {
			probe.Close()
			writable = "1"
		}
	}
	header := q.w.Header()
	header.Set("Content-Type", "application/octet-stream")
	header.Set("X-File-Time", strconv.FormatInt(info.ModTime().Unix(), 10))
	header.Set("X-File-Size", strconv.FormatInt(info.Size(), 10))
	header.Set("X-File-Writable", writable)
	_, _ = q.w.Write(data)
	return nil
}

// saveAction: átmeneti fájlba, aztán átnevezéssel; ha azóta más is módosította, csak force-ra.
func saveAction(q request) (any, error) {
	fs, path, err := q.path("path")
	if err != nil {
		return nil, err
	}
	data, err := io.ReadAll(q.r.Body)
	if err != nil {
		return nil, fail("The upload was interrupted")
	}
	stamp, size, force := q.text("time"), q.text("size"), q.text("force") == "1"
	target := path
	if resolved, err := fs.RealPath(path); err == nil {
		target = resolved // a link célját írjuk, a linket magát nem cseréljük le
	}
	info, statError := fs.Stat(target)
	if _, local := fs.(localFiles); local && errors.Is(statError, os.ErrPermission) {
		return nil, statError // nem tudni, ott van-e még
	}
	exists := statError == nil
	if exists && !info.Mode().IsRegular() {
		return nil, fail("Not a regular file")
	}
	if exists && !force && stamp != "" && (strconv.FormatInt(info.ModTime().Unix(), 10) != stamp || strconv.FormatInt(info.Size(), 10) != size) {
		return map[string]any{"changed": true, "time": 0, "size": 0}, nil
	}
	if !exists && !force && stamp != "" {
		return nil, fail("The file has been deleted")
	}
	if _, err := fs.Stat(fs.dir(target)); err != nil {
		return nil, fail("Directory not found")
	}
	temporary := fs.join(fs.dir(target), ".commander-"+randomHex(6))
	if err := writeFile(fs, temporary, data, os.O_CREATE|os.O_EXCL); err != nil {
		_ = fs.Remove(temporary)
		if !exists || !onlyInPlace(fs, target, err) {
			return nil, err
		}
		if err := rewrite(fs, target, data); err != nil {
			return nil, err
		}
		return savedState(fs, target)
	}
	mode := os.FileMode(0o644)
	if exists {
		mode = info.Mode().Perm()
	}
	_ = fs.Chmod(temporary, mode)
	fs.keepOwner(temporary, info)
	inherit(fs, target, temporary)
	if err := fs.Rename(temporary, target); err != nil {
		_ = fs.Remove(temporary)
		return nil, err
	}
	return savedState(fs, target)
}

func savedState(fs filesystem, path string) (any, error) {
	saved, err := fs.Stat(path)
	if err != nil {
		return nil, err
	}
	return map[string]int64{"time": saved.ModTime().Unix(), "size": saved.Size()}, nil
}

// rewrite: a meglévő fájl új tartalma helyben; ha nem sikerül végigírni, a régi kerül vissza.
func rewrite(fs filesystem, path string, data []byte) error {
	file, _, err := openFile(fs, path)
	if err != nil {
		return err
	}
	old, err := io.ReadAll(file)
	file.Close()
	if err != nil {
		return err
	}
	if err := writeFile(fs, path, data, os.O_TRUNC); err != nil {
		_ = writeFile(fs, path, old, os.O_TRUNC)
		return err
	}
	return nil
}

// writeFile: új fájl (O_CREATE|O_EXCL), amit a végleges jogaiig más nem olvashat, vagy a meglévő felülírása (O_TRUNC).
func writeFile(fs filesystem, path string, data []byte, mode int) error {
	file, err := fs.OpenFile(path, os.O_WRONLY|mode, 0o600)
	if err != nil {
		return err
	}
	_, err = file.Write(data)
	if closeError := file.Close(); err == nil {
		err = closeError
	}
	return err
}

// changeable: írásvédett, rejtett, rendszer, archiválandó (a Windows FILE_ATTRIBUTE_ bitjei).
const changeable = 0x01 | 0x02 | 0x04 | 0x20

// attributesAction: Ctrl+A, jogok (set, clear bitmaszkok) és módosítási idő.
func attributesAction(q request) (any, error) {
	fs, base, err := q.folder("path")
	if err != nil {
		return nil, err
	}
	var names []string
	if err := q.list(&names); err != nil {
		return nil, err
	}
	set, clear := os.FileMode(q.number("set")), os.FileMode(q.number("clear"))
	fileSet, fileClear := uint32(q.number("fileset")), uint32(q.number("fileclear"))
	stamp := q.text("time")
	errorsFound := []string{}
	var denied error
	refused := func(name string, err error) {
		errorsFound = append(errorsFound, name+": "+explain(err))
		if permitHelps(err, fs) {
			denied = err
		}
	}
	for _, name := range names {
		if !fs.validName(name) {
			return nil, fail("Invalid file name")
		}
		path := fs.join(base, name)
		info, err := fs.Lstat(path)
		if errors.Is(err, os.ErrPermission) {
			refused(name, err)
			continue
		} else if err != nil {
			errorsFound = append(errorsFound, name+": File not found")
			continue
		}
		if info.Mode()&os.ModeSymlink == 0 && (set != 0 || clear != 0) {
			if err := fs.Chmod(path, (info.Mode().Perm()|set)&^clear); err != nil {
				refused(name, err)
				continue
			}
		}
		if fileSet|fileClear != 0 {
			if _, local := fs.(localFiles); !local {
				return nil, fail("There are no such attributes here")
			}
			if err := setFileAttributes(path, fileSet&changeable, fileClear&changeable); err != nil {
				refused(name, err)
				continue
			}
		}
		if stamp != "" {
			seconds, _ := strconv.ParseInt(stamp, 10, 64)
			moment := time.Unix(seconds, 0)
			if err := fs.Chtimes(path, moment); err != nil {
				refused(name, err)
			}
		}
	}
	return map[string]any{"errors": errorsFound, "permit": denied != nil}, nil
}

// sortedEntries: egy mappa tételei név szerint; a linkek a saját adataikkal.
func sortedEntries(fs filesystem, path string) ([]os.FileInfo, error) {
	entries, err := fs.ReadDir(path)
	sort.Slice(entries, func(a, b int) bool { return entries[a].Name() < entries[b].Name() })
	return entries, err
}
