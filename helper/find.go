package main

// Alt+F7: fájlok keresése név, tartalom, méret, idő szerint; ugyanaz, mint a szerveren a tools.php-ban.

import (
	"bytes"
	"encoding/base64"
	"encoding/json"
	"io"
	"os"
	"regexp"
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

// contains: benne van-e a szöveg; known hamis, ha a fájl nem olvasható.
func (o *findOptions) contains(fs filesystem, path string, stopped func() error) (found, known bool) {
	info, err := fs.Stat(path)
	if err != nil || !info.Mode().IsRegular() {
		return false, false
	}
	file, err := fs.OpenFile(path, os.O_RDONLY, 0)
	if err != nil {
		return false, false
	}
	defer file.Close()
	if o.content == nil {
		place, err := searchFile(file, 0, o.text, stopped)
		return place >= 0, err == nil
	}
	// Egész sorokat nézünk; a végtelen hosszú sort (bináris fájl) kis átfedéssel daraboljuk.
	buffer, tail := make([]byte, readLimit), []byte{}
	for offset := int64(0); ; {
		if stopped() != nil {
			return false, false
		}
		count, err := file.ReadAt(buffer, offset)
		if err != nil && err != io.EOF {
			return false, false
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
			return true, true
		}
		if last {
			return false, true
		}
		tail = bytes.Clone(rest)
	}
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
	options, err := newFindOptions(q.text("mask"), text, q.text("options"))
	if err != nil {
		return err
	}
	type folder struct {
		path  string
		depth int
	}
	stack := []folder{}
	if path == "" { // Windows: minden meghajtó
		for _, drive := range drives() {
			if native, err := native(drive.Path); err == nil {
				stack = append([]folder{{native, 1}}, stack...)
			}
		}
	} else if !leadsToDirectory(fs, path) {
		return fail("Directory not found")
	} else {
		stack = append(stack, folder{path, 0})
	}
	stream := startStream(q)
	// A version jelzi, hogy az options paramétert is értjük.
	if stream.send(map[string]any{"version": 2}) != nil {
		return nil
	}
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
			if stream.send(map[string]any{"scan": fs.client(dir.path)}) != nil {
				return nil
			}
		}
		entries, err := sortedEntries(fs, dir.path)
		if err != nil {
			continue
		}
		subdirs := []folder{}
		for _, info := range entries {
			name := info.Name()
			if (dir.depth == 0 && options.only != nil && !options.only[name]) || (options.exclude != nil && options.exclude.MatchString(name)) {
				continue
			}
			full := fs.join(dir.path, name)
			if info.IsDir() && (options.Depth == nil || dir.depth < *options.Depth) && !fs.pseudo(full) {
				subdirs = append(subdirs, folder{full, dir.depth + 1})
			}
			if !options.pattern.MatchString(name) {
				continue
			}
			if info.Mode()&os.ModeSymlink != 0 { // a méret és az idő a célé, de a mappára mutató link nem mappa
				if target, err := fs.Stat(full); err == nil && !target.IsDir() {
					info = renamedInfo{target, name}
				}
			}
			if !options.matches(info) {
				continue
			}
			if len(text) > 0 {
				if contains, known := options.contains(fs, full, stopped); !known || contains == options.Without {
					continue
				}
			}
			message := map[string]any{"found": fs.client(full), "dir": info.IsDir(), "size": info.Size(), "time": info.ModTime().Unix(), "mode": unixMode(info)}
			if info.IsDir() {
				message["size"] = 0
			}
			if stream.send(message) != nil {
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

// renamedInfo: egy link céljának adatai a link nevével.
type renamedInfo struct {
	os.FileInfo
	name string
}

func (r renamedInfo) Name() string { return r.name }
