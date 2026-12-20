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
	"path/filepath"
	"regexp"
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
func canonical(path string) string {
	path = filepath.Clean(path)
	current := filepath.Dir(path)
	if current == path {
		return path
	}
	rest := filepath.Base(path)
	for {
		if real, err := filepath.EvalSymlinks(current); err == nil {
			return filepath.Join(real, rest)
		}
		parent := filepath.Dir(current)
		if parent == current {
			return filepath.Join(current, rest)
		}
		rest = filepath.Join(filepath.Base(current), rest)
		current = parent
	}
}

// sameFilesystem: egyetlen átnevezéssel odavihető-e.
func sameFilesystem(from, to string) bool {
	parent := filepath.Dir(canonical(to))
	for {
		if info, err := os.Stat(parent); err == nil && info.IsDir() {
			break
		}
		next := filepath.Dir(parent)
		if next == parent {
			break
		}
		parent = next
	}
	return sameDevice(canonical(from), parent)
}

func isDirectory(path string) bool {
	info, err := os.Lstat(path)
	return err == nil && info.IsDir()
}

// leadsToDirectory: mappa, vagy mappára mutató link.
func leadsToDirectory(path string) bool {
	info, err := os.Stat(path)
	return err == nil && info.IsDir()
}

// walk: egy fájl vagy mappa a teljes tartalmával, a mappák elöl; a linkekbe nem lép be.
// Áthelyezésnél, ami egyben átnevezhető, az egyetlen tétel; a többi mappa a végén még egyszer jön, törlésre.
func walk(path, to string, move bool, into *[]entry) error {
	info, err := os.Lstat(path)
	if err != nil {
		return fail("File not found: " + toClient(path))
	}
	dir := info.IsDir()
	whole := move && !leadsToDirectory(to) && sameFilesystem(path, to)
	item := entry{From: toClient(path), Dir: dir}
	if !dir && !whole && info.Mode().IsRegular() {
		item.Size = info.Size()
	}
	if to != "" {
		item.To = toClient(to)
	}
	*into = append(*into, item)
	if !dir || whole {
		return nil
	}
	names, _ := sortedNames(path)
	for _, name := range names {
		next := ""
		if to != "" {
			next = filepath.Join(to, name)
		}
		if err := walk(filepath.Join(path, name), next, move, into); err != nil {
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
	base, err := q.path("path")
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
	if target != "" {
		if destination, err = mustNative(target); err != nil {
			return nil, err
		}
	}
	into := len(names) > 1 || strings.HasSuffix(target, "/") || leadsToDirectory(destination)
	items := []entry{}
	for _, name := range names {
		if !validName(name) {
			return nil, fail("Invalid file name")
		}
		root := filepath.Join(base, name)
		to := destination
		if into {
			to = filepath.Join(destination, name)
		}
		if target != "" {
			source, result := canonical(root), canonical(to)
			// Windowson a kis- és nagybetű cseréje ugyanaz a fájl, de érvényes átnevezés.
			recase := move && source != result && filepath.Base(source) != filepath.Base(result)
			if samePath(source, result) && !recase {
				return nil, fail("You can't " + verb + " a file to itself")
			}
			if isDirectory(root) && hasPathPrefix(result, source) {
				return nil, fail("You can't " + verb + " a directory into itself")
			}
		} else {
			to = ""
		}
		if err := walk(root, to, move, &items); err != nil {
			return nil, err
		}
	}
	return map[string]any{"items": items}, nil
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
	stream := startStream(q)
	last := time.Time{}
	for index, item := range items {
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
			from, err := mustNative(item.From)
			if err != nil {
				return err
			}
			to := ""
			if item.To != "" {
				if to, err = mustNative(item.To); err != nil {
					return err
				}
			}
			switch {
			case action == "delete":
				return os.Remove(from)
			case action == "move" && item.Remove:
				_, err := removePath(from, true)
				return err
			case action == "move":
				return moveItem(from, to, itemMode, report)
			default:
				return copyItem(from, to, itemMode, report)
			}
		}()
		switch {
		case errors.Is(err, errAborted):
			return nil
		case errors.Is(err, errExists):
			_ = stream.send(map[string]any{"stop": index, "exists": true})
			return nil
		case err != nil:
			_ = stream.send(map[string]any{"stop": index, "error": explain(err)})
			return nil
		}
	}
	_ = stream.send(map[string]any{"done": true})
	return nil
}

func copyItem(from, to, mode string, report func(int64) error) error {
	info, err := os.Lstat(from)
	if err != nil {
		return err
	}
	if err := os.MkdirAll(filepath.Dir(to), 0o777); err != nil {
		return fail("Can't create the directory: " + explain(err))
	}
	if info.IsDir() {
		if leadsToDirectory(to) {
			return nil
		}
		if _, err := os.Lstat(to); err == nil {
			return fail("A file with this name already exists")
		}
		if err := os.Mkdir(to, info.Mode().Perm()|0o700); err != nil {
			return err
		}
		return nil
	}
	if isDirectory(to) {
		return fail("A directory with this name already exists")
	}
	_, statError := os.Lstat(to)
	exists := statError == nil
	if mode == "ask" && exists {
		return errExists
	}
	if mode == "append" && exists {
		return appendFile(from, to, report)
	}

	// Átmeneti néven készül, így megszakadáskor a régi fájl ép marad, és félkész sem keletkezik.
	temporary := filepath.Join(filepath.Dir(to), ".commander-"+randomHex(6))
	defer os.Remove(temporary)
	if info.Mode()&os.ModeSymlink != 0 {
		link, err := os.Readlink(from)
		if err != nil {
			return err
		}
		if err := os.Symlink(link, temporary); err != nil {
			return err
		}
	} else {
		if err := copyContents(from, temporary, false, report); err != nil {
			return err
		}
		_ = os.Chmod(temporary, info.Mode().Perm())
		_ = os.Chtimes(temporary, info.ModTime(), info.ModTime())
	}
	return os.Rename(temporary, to)
}

func appendFile(from, to string, report func(int64) error) error {
	info, err := os.Stat(to)
	if err != nil {
		return err
	}
	if source, err := os.Stat(from); err == nil && os.SameFile(source, info) {
		return fail("You can't append a file to itself")
	}
	if err := copyContents(from, to, true, report); err != nil {
		_ = os.Truncate(to, info.Size())
		return err
	}
	return nil
}

func copyContents(from, to string, appendTo bool, report func(int64) error) error {
	input, _, err := openFile(from)
	if err != nil {
		return err
	}
	defer input.Close()
	flags := os.O_WRONLY | os.O_CREATE | os.O_EXCL
	if appendTo {
		flags = os.O_WRONLY | os.O_APPEND
	}
	output, err := os.OpenFile(to, flags, 0o600) // amíg nem kapja meg a végleges jogait, más ne olvashassa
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
		return fail("The file couldn't be written completely")
	}
	return nil
}

// moveItem: átnevezés, vagy másik meghajtóra másolás és törlés.
func moveItem(from, to, mode string, report func(int64) error) error {
	info, err := os.Lstat(from)
	if err != nil {
		return err
	}
	_, statError := os.Lstat(to)
	exists := statError == nil
	if (info.IsDir() && exists && !samePath(canonical(from), canonical(to))) || mode == "append" || !sameFilesystem(from, to) {
		if err := copyItem(from, to, mode, report); err != nil {
			return err
		}
		if !info.IsDir() {
			return os.Remove(from)
		}
		return nil
	}
	recase := samePath(canonical(from), canonical(to))
	if isDirectory(to) && !recase {
		return fail("A directory with this name already exists")
	}
	if exists && mode == "ask" && !recase {
		return errExists
	}
	if err := os.MkdirAll(filepath.Dir(to), 0o777); err != nil {
		return fail("Can't create the directory: " + explain(err))
	}
	return os.Rename(from, to)
}

// ------------------------------------------------------------------ Mappaméretek, fájlkeresés

func sizesAction(q request) error {
	var paths []string
	if err := q.list(&paths); err != nil {
		return err
	}
	stream := startStream(q)
	last := time.Time{}
	results := []map[string]int64{}
	for index, value := range paths {
		total := map[string]int64{"files": 0, "dirs": 0, "bytes": 0, "denied": 0}
		seen := map[string]bool{}
		path, err := mustNative(value)
		stack := []string{path}
		if err != nil {
			stack = nil
			total["denied"]++
		}
		for len(stack) > 0 {
			dir := stack[len(stack)-1]
			stack = stack[:len(stack)-1]
			entries, err := os.ReadDir(dir)
			if err != nil {
				total["denied"]++
				continue
			}
			for _, item := range entries {
				full := filepath.Join(dir, item.Name())
				info, err := os.Lstat(full)
				if err != nil {
					continue
				}
				if info.IsDir() {
					total["dirs"]++
					stack = append(stack, full)
					continue
				}
				total["files"]++
				if key, linked := hardLinkKey(info); linked {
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
	path, err := native(value)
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
	} else if !leadsToDirectory(path) {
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
			if stream.send(map[string]any{"scan": toClient(dir)}) != nil {
				return nil
			}
		}
		names, err := sortedNames(dir)
		if err != nil {
			continue
		}
		subdirs := []string{}
		for _, name := range names {
			full := filepath.Join(dir, name)
			dir := isDirectory(full)
			if dir && !pseudoFilesystem(full) {
				subdirs = append(subdirs, full)
			}
			if !pattern.MatchString(name) {
				continue
			}
			if len(text) > 0 {
				if dir || !fileContains(full, text, stopped) {
					continue
				}
			}
			if stream.send(map[string]any{"found": toClient(full), "dir": dir}) != nil {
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

func fileContains(path string, needle []byte, stopped func() error) bool {
	info, err := os.Stat(path)
	if err != nil || !info.Mode().IsRegular() {
		return false
	}
	file, err := os.Open(path)
	if err != nil {
		return false
	}
	defer file.Close()
	found, err := searchFile(file, 0, needle, stopped)
	return err == nil && found >= 0
}
