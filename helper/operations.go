package main

// Hosszú műveletek: felmérés, másolás, áthelyezés, törlés, mappaméretek, fájlkeresés. Mint a szerveren:
// tételenként haladnak, és az első kérdéses tételnél megállnak, a folytatásról a Commander dönt.

import (
	"crypto/rand"
	"encoding/hex"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"os"
	"regexp"
	"sort"
	"strings"
	"time"
)

const (
	copyChunk     = 4 << 20
	reportEvery   = 50 * time.Millisecond
	heartbeatTime = 150 * time.Millisecond
)

var (
	errExists  = errors.New("exists")
	errAborted = errors.New("aborted")
	// Két külön gép között a Commander maga viszi át a fájlokat, ide ilyen kérés nem jön.
	errElsewhere = errors.New("The source and the target are on different computers")
)

// originalLeft: áthelyezésnél a másolat már kész, csak az eredetit nem lehet törölni.
type originalLeft struct{ error }

func (o originalLeft) Unwrap() error { return o.error }

func randomHex(count int) string {
	raw := make([]byte, count)
	_, _ = rand.Read(raw)
	return hex.EncodeToString(raw)
}

// ------------------------------------------------------------------ NDJSON-válasz

type streamWriter struct {
	w       http.ResponseWriter
	r       *http.Request
	flusher http.Flusher
}

func startStream(q request) *streamWriter {
	q.w.Header().Set("Content-Type", "application/x-ndjson; charset=utf-8")
	q.w.WriteHeader(http.StatusOK)
	flusher, _ := q.w.(http.Flusher)
	return &streamWriter{q.w, q.r, flusher}
}

// send: egy üzenet; hibát ad, ha a Commander bontotta a kapcsolatot.
func (s *streamWriter) send(message map[string]any) error {
	data, _ := json.Marshal(message)
	if _, err := s.w.Write(append(data, '\n')); err != nil {
		return errAborted
	}
	if s.flusher != nil {
		s.flusher.Flush()
	}
	if s.r.Context().Err() != nil {
		return errAborted
	}
	return nil
}

// ------------------------------------------------------------------ Felmérés

type entry struct {
	From   string `json:"from"`
	Dir    bool   `json:"dir"`
	Size   int64  `json:"size"`
	To     string `json:"to,omitempty"`
	Remove bool   `json:"remove,omitempty"`
	Unread bool   `json:"unread,omitempty"` // nem olvasható mappa: a tartalma kimaradt a listából
}

// canonical: a valódi hely; a létező szülőmappa linkjeit feloldja, a maradékot változatlanul hozzáteszi.
// Magát az utolsó nevet nem oldja fel: egy link és a célja két külön fájl.
func canonical(fs filesystem, path string) string {
	path = fs.clean(path)
	current := fs.dir(path)
	if current == path {
		return path
	}
	rest := fs.base(path)
	for {
		if real, err := fs.RealPath(current); err == nil {
			return fs.join(real, rest)
		}
		parent := fs.dir(current)
		if parent == current {
			return fs.join(current, rest)
		}
		rest = fs.join(fs.base(current), rest)
		current = parent
	}
}

// sameFilesystem: egyetlen átnevezéssel odavihető-e.
func sameFilesystem(fs filesystem, from, to string) bool {
	parent := fs.dir(canonical(fs, to))
	for !leadsToDirectory(fs, parent) {
		next := fs.dir(parent)
		if next == parent {
			break
		}
		parent = next
	}
	return fs.sameDevice(canonical(fs, from), parent)
}

func isDirectory(fs filesystem, path string) bool {
	info, err := fs.Lstat(path)
	return err == nil && info.IsDir()
}

// leadsToDirectory: mappa, vagy mappára mutató link.
func leadsToDirectory(fs filesystem, path string) bool {
	info, err := fs.Stat(path)
	return err == nil && info.IsDir()
}

// walk: egy fájl vagy mappa a teljes tartalmával, a mappák elöl; a linkekbe nem lép be.
// Áthelyezésnél, ami egyben átnevezhető, az egyetlen tétel; a többi mappa a végén még egyszer jön, törlésre.
// Az other a cél fájlrendszere; csak a tömörített fájloknál más, mint a forrásé.
func walk(fs filesystem, path string, info os.FileInfo, other filesystem, to string, move bool, into *[]entry) error {
	dir := info.IsDir()
	whole := move && to != "" && fs == other && (!leadsToDirectory(fs, to) || recased(fs, path, to)) && sameFilesystem(fs, path, to)
	item := entry{From: fs.client(path), Dir: dir}
	if !dir && !whole && info.Mode().IsRegular() {
		item.Size = info.Size()
	}
	if to != "" {
		item.To = other.client(to)
	}
	at := len(*into)
	*into = append(*into, item)
	if !dir || whole {
		return nil
	}
	children, err := sortedEntries(fs, path)
	if errors.Is(err, os.ErrPermission) {
		(*into)[at].Unread = true
	} else if err != nil {
		return err // pl. megszakadt a kapcsolat: a hiányos lista hiányos másolat lenne
	}
	for _, child := range children {
		next := ""
		if to != "" {
			next = other.join(to, child.Name())
		}
		if err := walk(fs, fs.join(path, child.Name()), child, other, next, move, into); err != nil {
			return err
		}
	}
	if move {
		removal := item
		removal.Remove = true
		*into = append(*into, removal)
	}
	return nil
}

// recased: a cél ugyanaz a fájl vagy mappa, csak más kis- és nagybetűkkel (Windowson, a telefonok közös tárhelyén).
func recased(fs filesystem, from, to string) bool {
	source, result := canonical(fs, from), canonical(fs, to)
	return source != result && fs.samePath(source, result)
}

func scanAction(q request) (any, error) {
	fs, base, err := q.folder("path")
	if err != nil {
		return nil, err
	}
	var names []string
	if err := q.list(&names); err != nil {
		return nil, err
	}
	target := q.text("target")
	move := q.text("move") == "1"
	verb := map[bool]string{true: "move", false: "copy"}[move]
	destination := ""
	other := fs
	if target != "" {
		if other, destination, err = q.archives.resolve(target, asTarget); err != nil {
			return nil, err
		}
		if homeOf(other) != homeOf(fs) {
			return nil, errElsewhere
		}
		if archive, inside := other.(*archiveFiles); inside {
			if err := archive.readOnly(); err != nil {
				return nil, err
			}
		}
	}
	if archive, inside := fs.(*archiveFiles); inside && move {
		if err := archive.readOnly(); err != nil {
			return nil, err
		}
	}
	// exact: a cél maga az új név, akkor is, ha már van ilyen mappa.
	into := q.text("exact") != "1" && (len(names) > 1 || strings.HasSuffix(target, "/") ||
		leadsToDirectory(other, destination) && !(move && other == fs && len(names) == 1 && recased(fs, fs.join(base, names[0]), destination)))
	items := []entry{}
	for _, name := range names {
		if !fs.validName(name) {
			return nil, fail("Invalid file name")
		}
		root := fs.join(base, name)
		to := destination
		if into {
			to = other.join(destination, name)
		}
		if target != "" && other != fs {
			if holdsArchive(fs, root, other) {
				return nil, fail("You can't " + verb + " an archive into itself")
			}
		} else if target != "" {
			source, result := canonical(fs, root), canonical(fs, to)
			// Windowson a kis- és nagybetű cseréje ugyanaz a fájl, de érvényes átnevezés.
			recase := move && source != result && fs.base(source) != fs.base(result)
			if fs.samePath(source, result) && !recase {
				return nil, fail("You can't " + verb + " a file to itself")
			}
			if isDirectory(fs, root) && fs.hasPathPrefix(result, source) {
				return nil, fail("You can't " + verb + " a directory into itself")
			}
		} else {
			to = ""
		}
		info, err := fs.Lstat(root)
		if errors.Is(err, os.ErrNotExist) {
			return nil, fail("File not found: " + fs.client(root))
		} else if err != nil {
			return nil, err
		}
		if err := walk(fs, root, info, other, to, move, &items); err != nil {
			return nil, err
		}
	}
	if archive, inside := fs.(*archiveFiles); inside {
		items = archive.inOrder(items)
	}
	return map[string]any{"items": items}, nil
}

// holdsArchive: a path maga az archívum, amelyikbe másolnánk, vagy egy mappa, amelyikben az van.
func holdsArchive(fs filesystem, path string, target filesystem) bool {
	for {
		archive, inside := target.(*archiveFiles)
		if !inside {
			return false
		}
		if archive.host == fs {
			source, file := canonical(fs, path), canonical(fs, archive.file)
			return fs.samePath(source, file) || (isDirectory(fs, path) && fs.hasPathPrefix(file, source))
		}
		target = archive.host
	}
}

// inOrder: előbb a mappák, aztán a fájlok az archívumbeli sorrendjükben, hogy egyszer kelljen végigolvasni; a
// kiürült mappák törlése a végén.
func (a *archiveFiles) inOrder(items []entry) []entry {
	dirs, files, removals := []entry{}, []entry{}, []entry{}
	places := map[string]int{}
	for _, item := range items {
		switch {
		case item.Remove:
			removals = append(removals, item)
		case item.Dir:
			dirs = append(dirs, item)
		default:
			files = append(files, item)
			if found, err := a.lookup(strings.TrimPrefix(item.From, a.label), false); err == nil {
				places[item.From] = found.order()
				if found.index >= 0 && a.entries[found.index].Target > 0 {
					places[item.From] = a.entries[found.index].Target - 1
				}
			}
		}
	}
	sort.SliceStable(files, func(i, j int) bool { return places[files[i].From] < places[files[j].From] })
	return append(append(dirs, files...), removals...)
}

// ------------------------------------------------------------------ Másolás, áthelyezés, törlés

func processAction(q request) error {
	action := q.text("action")
	var items []entry
	if err := q.list(&items); err != nil {
		return err
	}
	mode := q.text("mode")
	if mode == "" {
		mode = "ask"
	}
	first := q.text("first")
	if len(items) == 0 {
		return fail("Invalid parameter: data")
	}
	if _, _, err := q.archives.resolve(items[0].From, asFile); err != nil { // a stream előtt, hogy a bejelentkezést még kérni lehessen
		return err
	}
	if err := needPasswords(q, action, items); err != nil {
		return err
	}
	stream := startStream(q)
	last := time.Time{}
	// Ami archívumba kerül, annak az eredetijét csak akkor töröljük, amikor az archívum már kész.
	later := []func() error{}
	finish := func() bool {
		err := q.archives.commit(commitReporter(stream))
		for _, remove := range later {
			if err == nil {
				err = remove()
			}
		}
		if err == nil {
			err = q.archives.commit(commitReporter(stream)) // ha az eredeti is archívumban volt
		}
		if err != nil && !errors.Is(err, errAborted) {
			_ = stream.send(map[string]any{"failed": explain(err)})
		}
		return err == nil
	}
	for index, item := range items {
		q.archives.item = index
		itemMode := mode
		if index == 0 && first != "" {
			itemMode = first
		}
		report := func(bytes int64) error {
			if time.Since(last) < reportEvery {
				return nil
			}
			last = time.Now()
			return stream.send(map[string]any{"at": index, "bytes": bytes})
		}
		if report(0) == errAborted {
			return nil
		}
		places := []filesystem{}
		err := func() error {
			fs, from, err := q.archives.resolve(item.From, asFile) // szakadás után új kapcsolat lehet
			if err != nil {
				return err
			}
			other, to := fs, ""
			if item.To != "" {
				if other, to, err = q.archives.resolve(item.To, asTarget); err != nil {
					return err
				}
				if homeOf(other) != homeOf(fs) {
					return errElsewhere
				}
			}
			places = append(places, fs, other)
			if item.Unread && !item.Remove && action != "delete" {
				return os.ErrPermission // különben szó nélkül üres mappa lenne belőle
			}
			remove := func(action func() error) error { return action() }
			if _, inside := other.(*archiveFiles); inside && other != fs {
				remove = func(action func() error) error {
					later = append(later, action)
					return nil
				}
			}
			switch {
			case item.Remove:
				return remove(func() error {
					_, err := removePath(fs, from, true)
					return err
				})
			case action == "delete":
				err := fs.Remove(from)
				if err != nil && item.Unread { // nem üres, de nem látjuk, mi van benne
					return os.ErrPermission
				}
				return err
			case action == "move":
				return moveItem(fs, from, other, to, itemMode, report, remove)
			default:
				return copyItem(fs, from, other, to, itemMode, report)
			}
		}()
		switch {
		case errors.Is(err, errAborted):
			return nil
		case errors.Is(err, errExists):
			if finish() {
				_ = stream.send(map[string]any{"stop": index, "exists": true})
			}
			return nil
		case err != nil:
			if finish() {
				_ = stream.send(map[string]any{"stop": index, "error": explain(err), "permit": len(places) > 0 && permitHelps(err, places...), "copied": errors.As(err, new(originalLeft))})
			}
			return nil
		}
	}
	if finish() {
		_ = stream.send(map[string]any{"done": true})
	}
	return nil
}

func copyItem(source filesystem, from string, fs filesystem, to, mode string, report func(int64) error) error {
	info, err := source.Lstat(from)
	if err != nil {
		return err
	}
	if err := fs.MkdirAll(fs.dir(to)); err != nil {
		return because("Can't create the directory", err)
	}
	if info.IsDir() {
		if leadsToDirectory(fs, to) {
			return nil
		}
		if _, err := fs.Lstat(to); err == nil {
			return fail("A file with this name already exists")
		}
		if err := fs.Mkdir(to, info.Mode().Perm()|0o700); err != nil {
			return err
		}
		return nil
	}
	if isDirectory(fs, to) {
		return fail("A directory with this name already exists")
	}
	_, statError := fs.Lstat(to)
	exists := statError == nil
	if mode == "ask" && exists {
		return errExists
	}
	if mode == "append" && exists {
		return appendFile(source, from, fs, to, report)
	}

	if archive, inside := fs.(*archiveFiles); inside { // a kérés végén egyszerre íródik ki
		return archive.add(source, from, info, to)
	}

	// Átmeneti néven készül, így megszakadáskor a régi fájl ép marad, és félkész sem keletkezik.
	temporary := fs.join(fs.dir(to), ".commander-"+randomHex(6))
	defer fs.Remove(temporary)
	if info.Mode()&os.ModeSymlink != 0 {
		link, err := source.Readlink(from)
		if err != nil {
			return err
		}
		if err := fs.Symlink(link, temporary); err != nil {
			return err
		}
	} else {
		err := copyContents(source, from, fs, temporary, os.O_CREATE|os.O_EXCL, report)
		if err != nil && exists && onlyInPlace(fs, to, err) {
			if sameFile(source, from, fs, to) {
				return fail("You can't copy a file to itself")
			}
			if err := copyContents(source, from, fs, to, os.O_TRUNC, report); err != nil {
				return err
			}
			_ = fs.Chtimes(to, info.ModTime())
			return nil
		}
		if err != nil {
			return err
		}
		_ = fs.Chmod(temporary, info.Mode().Perm())
		_ = fs.Chtimes(temporary, info.ModTime())
	}
	inherit(fs, to, temporary)
	return fs.Rename(temporary, to)
}

func appendFile(source filesystem, from string, fs filesystem, to string, report func(int64) error) error {
	info, err := fs.Stat(to)
	if err != nil {
		return err
	}
	if sameFile(source, from, fs, to) {
		return fail("You can't append a file to itself")
	}
	if err := copyContents(source, from, fs, to, os.O_APPEND, report); err != nil {
		_ = fs.Truncate(to, info.Size())
		return err
	}
	return nil
}

// sameFile: a két név ugyanaz a fájl-e.
func sameFile(source filesystem, from string, fs filesystem, to string) bool {
	if source != fs {
		return false
	}
	real, sourceError := fs.RealPath(from)
	target, targetError := fs.RealPath(to)
	if sourceError == nil && targetError == nil && fs.samePath(real, target) {
		return true
	}
	input, sourceError := fs.Stat(from)
	output, targetError := fs.Stat(to)
	return sourceError == nil && targetError == nil && os.SameFile(input, output)
}

// onlyInPlace: a mappába nem lehet új (átmeneti) fájlt tenni, de a meglévő fájl írható.
func onlyInPlace(fs filesystem, path string, problem error) bool {
	if !errors.Is(problem, os.ErrPermission) {
		return false
	}
	if info, err := fs.Stat(path); err != nil || !info.Mode().IsRegular() {
		return false
	}
	file, err := fs.OpenFile(path, os.O_WRONLY, 0)
	if err != nil {
		return false
	}
	file.Close()
	return true
}

// copyContents: a mode új fájlt kér (O_CREATE|O_EXCL), a meglévő folytatását (O_APPEND) vagy felülírását (O_TRUNC).
func copyContents(source filesystem, from string, fs filesystem, to string, mode int, report func(int64) error) error {
	input, _, err := openFile(source, from)
	if err != nil {
		return err
	}
	defer input.Close()
	output, err := fs.OpenFile(to, os.O_WRONLY|mode, 0o600) // amíg nem kapja meg a végleges jogait, más ne olvashassa
	if err != nil {
		return err
	}
	buffer := make([]byte, copyChunk)
	copied := int64(0)
	for {
		count, readError := input.Read(buffer)
		if count > 0 {
			if _, err := output.Write(buffer[:count]); err != nil {
				output.Close()
				return err
			}
			copied += int64(count)
			if err := report(copied); err != nil {
				output.Close()
				return err
			}
		}
		if readError == io.EOF {
			break
		}
		if readError != nil {
			output.Close()
			return readError
		}
	}
	if err := output.Close(); err != nil {
		return writeProblem(err)
	}
	return nil
}

// moveItem: átnevezés, vagy másik meghajtóra másolás és törlés.
// A remove végzi az eredeti törlését (archívumba másoláskor csak később). A "remove" mode: a másolat már kész, csak a törlés maradt.
func moveItem(fs filesystem, from string, other filesystem, to, mode string, report func(int64) error, remove func(func() error) error) error {
	info, err := fs.Lstat(from)
	if err != nil {
		return err
	}
	left := func(err error) error {
		if err != nil {
			return originalLeft{err}
		}
		return nil
	}
	if mode == "remove" && !info.IsDir() {
		return left(fs.Remove(from))
	}
	if other != fs {
		if err := copyItem(fs, from, other, to, mode, report); err != nil || info.IsDir() {
			return err
		}
		return remove(func() error { return left(fs.Remove(from)) })
	}
	_, statError := fs.Lstat(to)
	exists := statError == nil
	if (info.IsDir() && exists && !fs.samePath(canonical(fs, from), canonical(fs, to))) || mode == "append" || !sameFilesystem(fs, from, to) {
		if err := copyItem(fs, from, fs, to, mode, report); err != nil {
			return err
		}
		if !info.IsDir() {
			return left(fs.Remove(from))
		}
		return nil
	}
	recase := fs.samePath(canonical(fs, from), canonical(fs, to))
	if isDirectory(fs, to) && !recase {
		return fail("A directory with this name already exists")
	}
	if exists && mode == "ask" && !recase {
		return errExists
	}
	if err := fs.MkdirAll(fs.dir(to)); err != nil {
		return because("Can't create the directory", err)
	}
	if err := fs.Rename(from, to); info.IsDir() || !fs.crossDevice(err) {
		return err
	}
	if err := copyItem(fs, from, fs, to, "overwrite", report); err != nil {
		return err
	}
	return left(fs.Remove(from))
}

// ------------------------------------------------------------------ Mappaméretek, fájlkeresés

func sizesAction(q request) error {
	var paths []string
	if err := q.list(&paths); err != nil {
		return err
	}
	if len(paths) > 0 {
		if _, _, err := q.archives.resolve(paths[0], asFolder); errors.As(err, new(loginError)) {
			return err
		}
	}
	stream := startStream(q)
	last := time.Time{}
	results := []map[string]int64{}
	for index, value := range paths {
		total := map[string]int64{"files": 0, "dirs": 0, "bytes": 0, "denied": 0}
		seen := map[string]bool{}
		fs, path, err := q.archives.resolve(value, asFolder)
		stack := []string{path}
		if err != nil {
			stack = nil
			total["denied"]++
		}
		for len(stack) > 0 {
			dir := stack[len(stack)-1]
			stack = stack[:len(stack)-1]
			entries, err := fs.ReadDir(dir)
			if err != nil {
				total["denied"]++
				continue
			}
			for _, info := range entries {
				if info.IsDir() {
					total["dirs"]++
					stack = append(stack, fs.join(dir, info.Name()))
					continue
				}
				total["files"]++
				if key, linked := fs.hardLinkKey(info); linked {
					if seen[key] {
						continue
					}
					seen[key] = true
				}
				total["bytes"] += info.Size()
			}
			if time.Since(last) >= heartbeatTime {
				last = time.Now()
				message := map[string]any{"at": index}
				for name, count := range total {
					message[name] = count
				}
				if stream.send(message) != nil {
					return nil
				}
			}
		}
		results = append(results, total)
	}
	_ = stream.send(map[string]any{"sizes": results, "done": true})
	return nil
}

// maskPattern: a DOS-os maszk (* és ?; a *.* mindenre illik); több maszk szóközzel vagy vesszővel.
func maskPattern(mask string) *regexp.Regexp {
	parts := []string{}
	for _, part := range regexp.MustCompile(`[\s,;]+`).Split(strings.TrimSpace(mask), -1) {
		if part == "" {
			continue
		}
		if part == "*" || part == "*.*" {
			return regexp.MustCompile(`^`)
		}
		quoted := regexp.QuoteMeta(part)
		quoted = strings.ReplaceAll(quoted, `\*`, `.*`)
		quoted = strings.ReplaceAll(quoted, `\?`, `.`)
		parts = append(parts, quoted)
	}
	if len(parts) == 0 {
		return regexp.MustCompile(`^`)
	}
	return regexp.MustCompile(`(?i)^(?:` + strings.Join(parts, "|") + `)$`)
}
