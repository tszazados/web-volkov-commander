package main

// Hosszú műveletek: felmérés, másolás, áthelyezés, törlés, mappaméretek, fájlkeresés. Mint a szerveren:
// tételenként haladnak, és az első kérdéses tételnél megállnak, a folytatásról a Commander dönt.

import (
	"crypto/rand"
	"encoding/base64"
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
	whole := move && fs == other && !leadsToDirectory(fs, to) && sameFilesystem(fs, path, to)
	item := entry{From: fs.client(path), Dir: dir}
	if !dir && !whole && info.Mode().IsRegular() {
		item.Size = info.Size()
	}
	if to != "" {
		item.To = other.client(to)
	}
	*into = append(*into, item)
	if !dir || whole {
		return nil
	}
	children, err := sortedEntries(fs, path)
	if err != nil && !errors.Is(err, os.ErrPermission) {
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
	into := len(names) > 1 || strings.HasSuffix(target, "/") || leadsToDirectory(other, destination)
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
				return fs.Remove(from)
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
				_ = stream.send(map[string]any{"stop": index, "error": explain(err)})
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
		return fail("Can't create the directory: " + explain(err))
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
		if err := copyContents(source, from, fs, temporary, false, report); err != nil {
			return err
		}
		_ = fs.Chmod(temporary, info.Mode().Perm())
		_ = fs.Chtimes(temporary, info.ModTime())
	}
	return fs.Rename(temporary, to)
}

func appendFile(source filesystem, from string, fs filesystem, to string, report func(int64) error) error {
	info, err := fs.Stat(to)
	if err != nil {
		return err
	}
	if source == fs {
		real, sourceError := fs.RealPath(from)
		target, targetError := fs.RealPath(to)
		same := sourceError == nil && targetError == nil && fs.samePath(real, target)
		if input, err := fs.Stat(from); same || (err == nil && os.SameFile(input, info)) {
			return fail("You can't append a file to itself")
		}
	}
	if err := copyContents(source, from, fs, to, true, report); err != nil {
		_ = fs.Truncate(to, info.Size())
		return err
	}
	return nil
}

func copyContents(source filesystem, from string, fs filesystem, to string, appendTo bool, report func(int64) error) error {
	input, _, err := openFile(source, from)
	if err != nil {
		return err
	}
	defer input.Close()
	flags := os.O_WRONLY | os.O_CREATE | os.O_EXCL
	if appendTo {
		flags = os.O_WRONLY | os.O_APPEND
	}
	output, err := fs.OpenFile(to, flags, 0o600) // amíg nem kapja meg a végleges jogait, más ne olvashassa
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
// A remove végzi az eredeti törlését (archívumba másoláskor csak később).
func moveItem(fs filesystem, from string, other filesystem, to, mode string, report func(int64) error, remove func(func() error) error) error {
	info, err := fs.Lstat(from)
	if err != nil {
		return err
	}
	if other != fs {
		if err := copyItem(fs, from, other, to, mode, report); err != nil || info.IsDir() {
			return err
		}
		return remove(func() error { return fs.Remove(from) })
	}
	_, statError := fs.Lstat(to)
	exists := statError == nil
	if (info.IsDir() && exists && !fs.samePath(canonical(fs, from), canonical(fs, to))) || mode == "append" || !sameFilesystem(fs, from, to) {
		if err := copyItem(fs, from, fs, to, mode, report); err != nil {
			return err
		}
		if !info.IsDir() {
			return fs.Remove(from)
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
		return fail("Can't create the directory: " + explain(err))
	}
	if err := fs.Rename(from, to); info.IsDir() || !fs.crossDevice(err) {
		return err
	}
	if err := copyItem(fs, from, fs, to, "overwrite", report); err != nil {
		return err
	}
	return fs.Remove(from)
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

func findFilesAction(q request) error {
	value, err := q.param("path")
	if err != nil {
		return err
	}
	fs, path, err := q.archives.resolve(value, asFolder)
	if err != nil {
		return err
	}
	text, _ := base64.StdEncoding.DecodeString(q.text("text"))
	pattern := maskPattern(q.text("mask"))
	stack := []string{}
	if path == "" { // Windows: minden meghajtó
		for _, drive := range drives() {
			if native, err := native(drive.Path); err == nil {
				stack = append([]string{native}, stack...)
			}
		}
	} else if !leadsToDirectory(fs, path) {
		return fail("Directory not found")
	} else {
		stack = append(stack, path)
	}
	stream := startStream(q)
	last := time.Time{}
	found := 0
	stopped := func() error {
		if time.Since(last) < heartbeatTime {
			return nil
		}
		last = time.Now()
		return stream.send(map[string]any{})
	}
	for len(stack) > 0 {
		dir := stack[len(stack)-1]
		stack = stack[:len(stack)-1]
		if time.Since(last) >= heartbeatTime {
			last = time.Now()
			if stream.send(map[string]any{"scan": fs.client(dir)}) != nil {
				return nil
			}
		}
		entries, err := sortedEntries(fs, dir)
		if err != nil {
			continue
		}
		subdirs := []string{}
		for _, info := range entries {
			name := info.Name()
			full := fs.join(dir, name)
			dir := info.IsDir()
			if dir && !fs.pseudo(full) {
				subdirs = append(subdirs, full)
			}
			if !pattern.MatchString(name) {
				continue
			}
			if len(text) > 0 {
				if dir || !fileContains(fs, full, text, stopped) {
					continue
				}
			}
			if stream.send(map[string]any{"found": fs.client(full), "dir": dir}) != nil {
				return nil
			}
			found++
			if found >= foundLimit {
				_ = stream.send(map[string]any{"done": true, "limit": true})
				return nil
			}
		}
		// A veremből visszafelé jönnek ki: így ábécérendben járja be őket.
		for i := len(subdirs) - 1; i >= 0; i-- {
			stack = append(stack, subdirs[i])
		}
	}
	_ = stream.send(map[string]any{"done": true})
	return nil
}

func fileContains(fs filesystem, path string, needle []byte, stopped func() error) bool {
	info, err := fs.Stat(path)
	if err != nil || !info.Mode().IsRegular() {
		return false
	}
	file, err := fs.OpenFile(path, os.O_RDONLY, 0)
	if err != nil {
		return false
	}
	defer file.Close()
	found, err := searchFile(file, 0, needle, stopped)
	return err == nil && found >= 0
}
