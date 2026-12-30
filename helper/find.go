package main

// Alt+F7: fájlok keresése név, tartalom, méret, idő szerint; ugyanaz, mint a szerveren a tools.php-ban.

import (
	"bytes"
	"encoding/base64"
	"encoding/json"
	"errors"
	"io"
	"os"
	"regexp"
	"sort"
	"strings"
	"time"
	"unicode"
	"unicode/utf8"
)

// findOptions: a néven és a szövegen túli feltételek; ami hiányzik, az nem szűr.
type findOptions struct {
	Exclude string   `json:"exclude"`
	Only    []string `json:"only"` // csak ezek a keresés mappájából
	MinSize *int64   `json:"minSize"`
	MaxSize *int64   `json:"maxSize"`
	After   *int64   `json:"after"`
	Before  *int64   `json:"before"`
	Depth   *int     `json:"depth"`
	Case    bool     `json:"case"`
	Word    bool     `json:"word"`
	Regex   bool     `json:"regex"`
	Without bool     `json:"without"`

	Archives bool `json:"archives"` // a tömörített fájlokban is
	Bulk     bool `json:"bulk"`     // csak fájlok, csomagokban (Ctrl+B)

	pattern *regexp.Regexp
	exclude *regexp.Regexp
	only    map[string]bool
	text    []byte
	content *regexp.Regexp // nil: elég az egyszerű keresés
}

func newFindOptions(mask string, text []byte, raw string) (*findOptions, error) {
	o := &findOptions{pattern: maskPattern(mask), text: text}
	if raw != "" && json.Unmarshal([]byte(raw), o) != nil {
		return nil, fail("Invalid parameter: options")
	}
	if strings.TrimSpace(o.Exclude) != "" {
		o.exclude = maskPattern(o.Exclude)
	}
	if len(o.Only) > 0 {
		o.only = map[string]bool{}
		for _, name := range o.Only {
			o.only[name] = true
		}
	}
	// ASCII szöveget és a nem UTF-8 bájtokat bájtonként keressük.
	ascii := bytes.IndexFunc(text, func(r rune) bool { return r >= utf8.RuneSelf }) < 0
	if len(text) == 0 || ((ascii || !utf8.Valid(text)) && !o.Case && !o.Word && !o.Regex) {
		return o, nil
	}
	source := string(text)
	if !o.Regex {
		source = regexp.QuoteMeta(source)
	}
	flags := "(?mi)"
	if o.Case {
		flags = "(?m)"
	}
	content, err := regexp.Compile(flags + "(?:" + source + ")")
	if err != nil {
		return nil, fail("Invalid regular expression")
	}
	o.content = content
	return o, nil
}

func (o *findOptions) matches(info os.FileInfo) bool {
	size, modified := info.Size(), info.ModTime().Unix()
	return o.pattern.MatchString(info.Name()) &&
		!(info.IsDir() && (len(o.text) > 0 || o.MinSize != nil || o.MaxSize != nil)) &&
		(o.MinSize == nil || size >= *o.MinSize) && (o.MaxSize == nil || size <= *o.MaxSize) &&
		(o.After == nil || modified >= *o.After) && (o.Before == nil || modified <= *o.Before)
}

// inData: van-e találat; egész szónál a találat két széle nem folytatódhat betűvel vagy számmal.
func (o *findOptions) inData(data []byte) bool {
	if !o.Word {
		return o.content.Match(data)
	}
	wordy := func(r rune) bool { return r == '_' || unicode.IsLetter(r) || unicode.IsNumber(r) }
	for from := 0; from <= len(data); {
		place := o.content.FindIndex(data[from:])
		if place == nil {
			return false
		}
		start, end := from+place[0], from+place[1]
		previous, _ := utf8.DecodeLastRune(data[:start])
		next, _ := utf8.DecodeRune(data[end:])
		if (start == 0 || !wordy(previous)) && (end == len(data) || !wordy(next)) {
			return true
		}
		_, step := utf8.DecodeRune(data[start:])
		from = start + max(1, step)
	}
	return false
}

// contains: benne van-e a szöveg; hibát ad, ha a fájl nem olvasható.
func (o *findOptions) contains(fs filesystem, path string, stopped func() error) (bool, error) {
	info, err := fs.Stat(path)
	if err != nil {
		return false, err
	}
	if !info.Mode().IsRegular() {
		return false, fail("Not a regular file")
	}
	if textDocument.MatchString(path) { // a dokumentum szövegében; ha nem olvasható, akkor a bájtjaiban
		text, err := documentText(fs, path, stopped)
		if err == nil {
			return o.containsIn(bytes.NewReader(text), stopped)
		}
		if stopped() != nil || errors.As(err, new(passwordError)) || errors.Is(err, errEncrypted) {
			return false, err
		}
	}
	file, err := fs.OpenFile(path, os.O_RDONLY, 0)
	if err != nil {
		return false, err
	}
	defer file.Close()
	return o.containsIn(file, stopped)
}

func (o *findOptions) containsIn(source io.ReaderAt, stopped func() error) (bool, error) {
	if o.content == nil {
		place, err := searchFile(source, 0, o.text, stopped)
		return place >= 0, err
	}
	// Egész sorokat nézünk; a végtelen hosszú sort (bináris fájl) kis átfedéssel daraboljuk.
	buffer, tail := make([]byte, readLimit), []byte{}
	for offset := int64(0); ; {
		if err := stopped(); err != nil {
			return false, err
		}
		count, err := source.ReadAt(buffer, offset)
		if err != nil && err != io.EOF {
			return false, err
		}
		offset += int64(count)
		last := err == io.EOF || count == 0
		data := append(tail, buffer[:count]...)
		end := bytes.LastIndexByte(data, '\n')
		if !last && end < 0 && len(data) < 4<<20 {
			tail = data
			continue
		}
		part, rest := data, []byte{}
		if !last && end >= 0 {
			part, rest = data[:end], data[end:]
		} else if !last {
			rest = data[len(data)-4096:]
		}
		if o.inData(part) {
			return true, nil
		}
		if last {
			return false, nil
		}
		tail = bytes.Clone(rest)
	}
}

// ------------------------------------------------------------------ A mappák bejárása

const (
	bulkLimit    = 50000
	bulkSize     = 500
	nestingLimit = 3 // ennyi archívum lehet egymásban
)

// Amelyik tömörített fájlban keresünk; a dokumentumok és programok belseje csak zavarna.
var documentName = regexp.MustCompile(`(?i)\.(epub|docx|xlsx|pptx|odt|ods|odp|apk|xpi)$`)

var errFinished = errors.New("finished") // elég találat van

// place: egy fájl vagy mappa a bejárás közben.
type place struct {
	path  string
	info  os.FileInfo // a linké, nem a céljáé
	depth int
}

// walker: a keresés, az almappák listája (Ctrl+B) és a duplikátumkeresés közös bejárása.
type walker struct {
	q       request
	options *findOptions
	stream  *streamWriter
	last    time.Time
	ordered bool // a tartalom is kell: az archívumokat a saját sorrendjükben olvassuk
	accept  func(fs filesystem, at place) error
	locked  map[string]bool // jelszó nélkül nem olvasható archívumok
	broken  int             // hibás archívumok
}

func newWalker(q request, ordered bool) (*walker, error) {
	text, _ := base64.StdEncoding.DecodeString(q.text("text"))
	options, err := newFindOptions(q.text("mask"), text, q.text("options"))
	if err != nil {
		return nil, err
	}
	return &walker{q: q, options: options, ordered: ordered || len(text) > 0, locked: map[string]bool{}}, nil
}

// alive: életjel a hosszú munka közben; hibát ad, ha a böngésző már nem figyel.
func (w *walker) alive() error {
	return w.tell(map[string]any{})
}

func (w *walker) tell(message map[string]any) error {
	if time.Since(w.last) < heartbeatTime {
		return nil
	}
	w.last = time.Now()
	return w.stream.send(message)
}

// run: a path paraméter mappájának bejárása. A stream indulása előtti hibát adja vissza, a többi a válaszban van.
func (w *walker) run(accept func(fs filesystem, at place) error) (bool, error) {
	w.accept = accept
	value, err := w.q.param("path")
	if err != nil {
		return false, err
	}
	fs, path, err := w.q.archives.resolve(value, asFolder)
	if err != nil {
		return false, err
	}
	if path != "" && !leadsToDirectory(fs, path) {
		return false, fail("Directory not found")
	}
	w.stream = startStream(w.q)
	// A version jelzi, hogy melyik paramétereket értjük.
	if w.stream.send(map[string]any{"version": 3}) != nil {
		return false, nil
	}
	if path != "" {
		err = w.folder(w.q.archives, fs, path, 0, 0)
	} else { // Windows: minden meghajtó
		for _, drive := range drives() {
			if native, problem := native(drive.Path); problem == nil && err == nil {
				err = w.folder(w.q.archives, fs, native, 1, 0)
			}
		}
	}
	return err == nil || err == errFinished, nil
}

// finish: a záró üzenet.
func (w *walker) finish(message map[string]any) {
	message["done"] = true
	if len(w.locked) > 0 {
		message["locked"] = len(w.locked)
	}
	if w.broken > 0 {
		message["broken"] = w.broken
	}
	_ = w.stream.send(message)
}

// list: egy mappa tételei, a kihagyandók nélkül.
func (w *walker) list(fs filesystem, path string, depth int) []place {
	entries, _ := sortedEntries(fs, path)
	result := make([]place, 0, len(entries))
	for _, info := range entries {
		name := info.Name()
		if (depth == 0 && w.options.only != nil && !w.options.only[name]) || (w.options.exclude != nil && w.options.exclude.MatchString(name)) {
			continue
		}
		result = append(result, place{fs.join(path, name), info, depth})
	}
	return result
}

func (w *walker) enters(fs filesystem, at place) bool {
	if w.options.Depth != nil && at.depth >= *w.options.Depth {
		return false
	}
	if at.info.IsDir() {
		return !fs.pseudo(at.path)
	}
	name := at.info.Name()
	return w.options.Archives && at.info.Mode().IsRegular() && archiveName.MatchString(name) && !documentName.MatchString(name)
}

func (w *walker) folder(session *archiveSession, fs filesystem, path string, depth, nested int) error {
	if err := w.tell(map[string]any{"scan": fs.client(path)}); err != nil {
		return err
	}
	places := w.list(fs, path, depth)
	inside := []place{}
	if _, packed := fs.(*archiveFiles); packed {
		// Egy archívumot egyben járunk be, hogy a tartalmát elejétől a végéig, egyszer kelljen kibontani.
		places = w.gather(fs, places, nil)
		if w.ordered {
			sort.SliceStable(places, func(i, j int) bool { return orderOf(places[i].info) < orderOf(places[j].info) })
		}
	}
	for _, at := range places {
		if err := w.accept(fs, at); err != nil {
			return err
		}
		if !w.enters(fs, at) {
			continue
		}
		if _, packed := fs.(*archiveFiles); !packed {
			inside = append(inside, at)
		} else if !at.info.IsDir() {
			if err := w.archive(session, fs, at, nested); err != nil {
				return err
			}
		}
	}
	for _, at := range inside {
		var err error
		if at.info.IsDir() {
			err = w.folder(session, fs, at.path, at.depth+1, nested)
		} else {
			err = w.archive(session, fs, at, nested)
		}
		if err != nil {
			return err
		}
	}
	return nil
}

// gather: a tételek az almappáikkal együtt, egy listában.
func (w *walker) gather(fs filesystem, places, all []place) []place {
	for _, at := range places {
		all = append(all, at)
		if at.info.IsDir() && w.enters(fs, at) {
			all = w.gather(fs, w.list(fs, at.path, at.depth+1), all)
		}
	}
	return all
}

func orderOf(info os.FileInfo) int {
	if entry, ok := info.(nodeInfo); ok {
		return entry.order
	}
	return 0
}

// archive: egy tömörített fájl tartalma. Egyszerre csak ez (és amiben benne van) van nyitva.
func (w *walker) archive(session *archiveSession, fs filesystem, at place, nested int) error {
	if nested >= nestingLimit {
		return nil
	}
	label := fs.client(at.path)
	if err := w.tell(map[string]any{"scan": label}); err != nil {
		return err
	}
	defer session.rewind(len(session.order), len(session.spare))
	inner, root, err := session.resolve(label, asFolder)
	if err != nil {
		w.unread(label, err)
		return w.alive()
	}
	if _, packed := inner.(*archiveFiles); !packed {
		return nil
	}
	return w.folder(session, inner, root, at.depth+1, nested+1)
}

// unread: egy archívum nem olvasható, mert jelszó kell hozzá, vagy mert hibás.
func (w *walker) unread(label string, err error) {
	var locked passwordError
	if errors.As(err, &locked) {
		w.locked[locked.label] = true
	} else if errors.Is(err, errEncrypted) || errors.Is(err, errBadPassword) {
		w.locked[label] = true
	} else {
		w.broken++
	}
}

// matching: egy tétel a feltételek szerint; linknél a méret és az idő a célé.
func (w *walker) matching(fs filesystem, at place) (os.FileInfo, bool) {
	info := at.info
	if !w.options.pattern.MatchString(info.Name()) {
		return nil, false
	}
	if info.Mode()&os.ModeSymlink != 0 { // a mappára mutató link nem mappa
		if target, err := fs.Stat(at.path); err == nil && !target.IsDir() {
			info = renamedInfo{target, info.Name()}
		}
	}
	return info, w.options.matches(info)
}

func describe(fs filesystem, path string, info os.FileInfo) map[string]any {
	size := info.Size()
	if info.IsDir() {
		size = 0
	}
	found := map[string]any{"found": fs.client(path), "dir": info.IsDir(), "size": size, "time": info.ModTime().Unix(), "mode": unixMode(info)}
	if owner := ownerOf(fs, info); owner != "" {
		found["owner"] = owner
	}
	if attributes := fileAttributes(info); attributes != nil {
		found["attributes"] = *attributes
	}
	return found
}

func findFilesAction(q request) error {
	w, err := newWalker(q, false)
	if err != nil {
		return err
	}
	found, limit := 0, foundLimit
	batch := []map[string]any{}
	if w.options.Bulk {
		limit = bulkLimit
	}
	flush := func() error {
		if len(batch) == 0 {
			return nil
		}
		err := w.stream.send(map[string]any{"list": batch})
		batch = batch[:0]
		return err
	}
	finished, err := w.run(func(fs filesystem, at place) error {
		info, matches := w.matching(fs, at)
		if !matches || (w.options.Bulk && (info.IsDir() || info.Mode()&os.ModeSymlink != 0 && leadsToDirectory(fs, at.path))) {
			return nil
		}
		if len(w.options.text) > 0 {
			contains, err := w.options.contains(fs, at.path, w.alive)
			if err != nil {
				if archive, packed := fs.(*archiveFiles); packed && (errors.Is(err, errEncrypted) || errors.As(err, new(passwordError))) {
					w.unread(archive.label, err)
				}
				return w.alive()
			}
			if contains == w.options.Without {
				return nil
			}
		}
		found++
		if message := describe(fs, at.path, info); !w.options.Bulk {
			if err := w.stream.send(message); err != nil {
				return err
			}
		} else if batch = append(batch, message); len(batch) >= bulkSize {
			if err := flush(); err != nil {
				return err
			}
		}
		if found >= limit {
			return errFinished
		}
		return nil
	})
	if err != nil || !finished || flush() != nil {
		return err
	}
	message := map[string]any{}
	if found >= limit {
		message["limit"] = true
	}
	w.finish(message)
	return nil
}

// renamedInfo: egy link céljának adatai a link nevével.
type renamedInfo struct {
	os.FileInfo
	name string
}

func (r renamedInfo) Name() string { return r.name }
