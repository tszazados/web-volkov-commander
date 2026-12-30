package main

// Tömörített fájlok mappaként: ha egy útvonalban egy tömörített fájl neve után még van valami
// ("pc:/a/b.zip/c/d.txt"), a maradék az archívumon belüli hely. Az archiveFiles ugyanolyan fájlrendszer, mint
// a többi, ezért minden művelet működik rajta. A módosítások a memóriában gyűlnek, és a kérés végén egyszerre
// íródnak ki: új fájl készül, és csak ha kész, akkor lép a régi helyére (archive_write.go).

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"io"
	"os"
	slashpath "path"
	"regexp"
	"runtime"
	"sort"
	"strings"
	"time"
)

// Amelyik nevű fájlba be lehet lépni. A Commander (paths.js) és az api.php listája ugyanez.
var archiveName = regexp.MustCompile(`(?i)\.(zip|jar|war|apk|xpi|epub|cbz|docx|xlsx|pptx|odt|ods|odp|7z|cb7|rar|cbr|iso|tar|tgz|tbz2?|txz|tzst|gz|bz2|xz|zst)$`)

var (
	errReadOnlyArchive = fail("This kind of archive can only be read")
	errNestedArchive   = fail("An archive inside another archive can only be read")
)

// purpose: mire kell az útvonal; ettől függ, hogy az utolsó név, ha tömörített fájl, fájl-e vagy mappa.
type purpose int

const (
	asFile   purpose = iota // maga a fájl
	asFolder                // a tartalma
	asTarget                // ide írunk: a még nem létező archívum is jó; a / a végén a tartalmát jelenti
)

// archiveSession: egy kérés alatt megnyitott archívumok; egy archívum mindig ugyanaz a példány.
type archiveSession struct {
	ctx   context.Context
	open  map[string]*archiveFiles // a Commander útvonala szerint
	order []*archiveFiles
	item  int      // a hosszú művelet éppen soros tétele
	spare []string // átmeneti fájlok ezen a gépen

	passwords map[string]string // archívumonként (archive_lock.go)
}

func newArchiveSession(ctx context.Context) *archiveSession {
	return &archiveSession{ctx: ctx, open: map[string]*archiveFiles{}, item: -1, passwords: map[string]string{}}
}

func (s *archiveSession) close() {
	for _, archive := range s.order {
		archive.release()
	}
	for _, file := range s.spare {
		_ = os.Remove(file)
	}
}

// rewind: az utóbb megnyitott archívumok és átmeneti fájlok elengedése, hogy sok archívum bejárásakor ne gyűljenek.
func (s *archiveSession) rewind(opened, spare int) {
	for _, archive := range s.order[opened:] {
		archive.release()
		delete(s.open, archive.label)
	}
	for _, file := range s.spare[spare:] {
		_ = os.Remove(file)
	}
	s.order, s.spare = s.order[:opened], s.spare[:spare]
}

// temporary: átmeneti fájl, amit a kérés végén törlünk.
func (s *archiveSession) temporary() (*os.File, error) {
	file, err := os.CreateTemp("", "commander-")
	if err == nil {
		s.spare = append(s.spare, file.Name())
	}
	return file, err
}

// resolve: mint a mustResolve (mappánál mint a resolve), de az archívumokba is belép, akár egymásban többe is.
func (s *archiveSession) resolve(path string, want purpose) (filesystem, string, error) {
	plain := mustResolve
	if want == asFolder {
		plain = resolve
	}
	slash := strings.IndexByte(path, '/')
	if slash < 0 {
		return plain(path)
	}
	drive, rest := path[:slash], slashpath.Clean(path[slash:])
	parts := strings.Split(rest[1:], "/")
	inside := len(parts) - 1
	if want == asFolder || (want == asTarget && strings.HasSuffix(path, "/")) {
		inside++
	}
	var fs filesystem
	start := 0
	for i := 0; i < inside; i++ {
		if !archiveName.MatchString(parts[i]) {
			continue
		}
		label := drive + "/" + strings.Join(parts[:i+1], "/")
		archive := s.open[label]
		if archive == nil {
			host, file := fs, "/"+strings.Join(parts[start:i+1], "/")
			if host == nil {
				var err error
				if host, file, err = mustResolve(label); err != nil {
					return nil, "", err
				}
			}
			info, err := host.Stat(file)
			fresh := errors.Is(err, os.ErrNotExist) && want == asTarget && fs == nil && creatable(file)
			if !fresh && (err != nil || !info.Mode().IsRegular()) {
				continue // tényleg mappa, vagy nincs ilyen
			}
			if archive, err = openArchive(s, host, file, label, info); err != nil {
				return nil, "", err
			}
			s.open[label] = archive
			s.order = append(s.order, archive)
		}
		fs, start = archive, i+1
	}
	if fs == nil {
		return plain(path)
	}
	return fs, "/" + strings.Join(parts[start:], "/"), nil
}

// commit: a megváltozott archívumok kiírása.
func (s *archiveSession) commit(progress commitProgress) error {
	for _, archive := range s.order {
		if err := archive.commit(progress); err != nil {
			return err
		}
	}
	return nil
}

// homeOf: az a fájlrendszer, amelyiken az archívum (akár több szinten át) valójában van.
func homeOf(fs filesystem) filesystem {
	for {
		archive, inside := fs.(*archiveFiles)
		if !inside {
			return fs
		}
		fs = archive.host
	}
}

// ------------------------------------------------------------------ A tartalom fája

// archiveEntry: az archívum egy tétele, ahogy a fájlban van.
type archiveEntry struct {
	Name   string // megtisztított útvonal, / nélkül az elején és a végén; "" a gyökér
	Dir    bool
	Size   int64
	Mode   os.FileMode // jogok, és ha nem közönséges fájl, a fajtája
	Time   time.Time
	Owner  string // "felhasználó:csoport", ha az archívum tárolja
	Link   string // szimbolikus link célja
	Target int    // másik tétel tartalma + 1 (kemény link); 0, ha saját
	Locked bool   // jelszó kell hozzá
	Skip   bool   // nem fájl (pl. a tar általános fejléce), de újraíráskor meg kell maradnia
}

// node: egy fájl vagy mappa az archívumban, a kérés közbeni módosításokkal.
type node struct {
	name     string
	parent   *node
	children map[string]*node // mappánál nem nil
	size     int64
	mode     os.FileMode
	stamp    time.Time
	owner    string
	link     string
	index    int                           // a tétel sorszáma, vagy -1
	added    int                           // az új tételek sorrendje
	item     int                           // a művelet tétele, amelyik hozzáadta
	content  func() (io.ReadCloser, error) // az új tartalom
	info     os.FileInfo                   // az új tétel eredetije (a tulajdonosa miatt)
	implied  bool                          // csak a benne lévők nevéből tudunk róla
	touched  bool                          // más a joga vagy az ideje
}

func (n *node) dir() bool { return n.children != nil }

func (n *node) path() string {
	if n.parent == nil {
		return ""
	}
	if up := n.parent.path(); up != "" {
		return up + "/" + n.name
	}
	return n.name
}

type nodeInfo struct {
	name  string
	size  int64
	mode  os.FileMode
	stamp time.Time
	order int
	owner string
}

func (i nodeInfo) Name() string       { return i.name }
func (i nodeInfo) Size() int64        { return i.size }
func (i nodeInfo) Mode() os.FileMode  { return i.mode }
func (i nodeInfo) ModTime() time.Time { return i.stamp }
func (i nodeInfo) IsDir() bool        { return i.mode.IsDir() }
func (i nodeInfo) Sys() any           { return ownerName(i.owner) }

const afterAll = 1 << 40 // az új tételek a régiek után jönnek

func (n *node) order() int {
	if n.index >= 0 {
		return n.index
	}
	return afterAll + n.added
}

func (n *node) stat() os.FileInfo {
	mode := n.mode
	if n.dir() {
		mode |= os.ModeDir
	}
	return nodeInfo{n.name, n.size, mode, n.stamp, n.order(), n.owner}
}

// cleanName: a tétel neve az archívumon belül. A .. nem vezethet ki belőle, és Windowson nem maradhat benne
// olyan jel, ami ott mást jelentene (a \ mappát váltana, a : rejtett adatfolyamba írna).
func cleanName(name string) string {
	name = strings.ReplaceAll(slashpath.Clean("/"+name), "\x00", "")
	if runtime.GOOS == "windows" {
		parts := strings.Split(name, "/")
		for i, part := range parts {
			part = strings.Map(func(char rune) rune {
				if char < 32 || strings.ContainsRune(`<>:"|?*\`, char) {
					return '_'
				}
				return char
			}, part)
			if strings.HasSuffix(part, ".") || strings.HasSuffix(part, " ") {
				part = part[:len(part)-1] + "_"
			}
			parts[i] = part
		}
		name = strings.Join(parts, "/")
	}
	return name[1:]
}

func buildTree(entries []archiveEntry, stamp time.Time) *node {
	root := &node{children: map[string]*node{}, mode: 0o755, stamp: stamp, index: -1}
	for index, entry := range entries {
		if entry.Skip {
			continue
		}
		if entry.Name == "" {
			if entry.Dir {
				root.index, root.mode, root.stamp, root.owner = index, entry.Mode.Perm(), entry.Time, entry.Owner
			}
			continue
		}
		parts := strings.Split(entry.Name, "/")
		parent := root
		for _, part := range parts[:len(parts)-1] {
			next := parent.children[part]
			if next == nil || !next.dir() { // ami alatt van valami, az mappa: link nem maradhat a helyén
				next = &node{name: part, parent: parent, children: map[string]*node{}, mode: 0o755, stamp: entry.Time, index: -1, implied: true}
				parent.children[part] = next
			}
			parent = next
		}
		name := parts[len(parts)-1]
		existing := parent.children[name]
		if existing != nil && existing.dir() && (entry.Dir || len(existing.children) > 0) {
			if entry.Dir {
				existing.index, existing.mode, existing.stamp, existing.owner, existing.implied = index, entry.Mode.Perm(), entry.Time, entry.Owner, false
			}
			continue
		}
		item := &node{name: name, parent: parent, size: entry.Size, mode: entry.Mode, stamp: entry.Time, owner: entry.Owner, link: entry.Link, index: index}
		if entry.Dir {
			item.children, item.mode, item.size = map[string]*node{}, entry.Mode.Perm(), 0
		}
		parent.children[name] = item // két azonos névből a későbbi érvényes
	}
	return root
}

// ------------------------------------------------------------------ Az archívum mint fájlrendszer

type archiveFiles struct {
	session *archiveSession
	host    filesystem
	file    string // az archívum a host saját alakjában, a linkek feloldva
	label   string // és a Commander útvonalaként
	kind    archiveKind
	opened  os.FileInfo // a megnyitáskori állapot; nil, ha még nincs meg a fájl
	reader  archiveReader
	entries []archiveEntry
	root    *node
	changed bool
	added   int
	hidden  bool // a nevek is titkosítva vannak
	tried   bool // a jelszó egy egész fájlon bevált (7z)
	probed  bool // a jelszót már kipróbáltuk olvasáshoz,
	sealed  bool // illetve íráshoz
}

func (a *archiveFiles) release() {
	if a.reader != nil {
		a.reader.Close()
		a.reader = nil
	}
}

func (a *archiveFiles) readOnly() error {
	if _, nested := a.host.(*archiveFiles); nested {
		return errNestedArchive
	}
	if a.kind.container == "7z" || a.kind.container == "rar" {
		if archiver(a.kind.container) == "" {
			return missingArchiver(a.kind.container)
		}
		return nil
	}
	if !a.kind.writable() {
		return errReadOnlyArchive
	}
	return nil
}

func (a *archiveFiles) lookup(path string, follow bool) (*node, error) {
	return a.walkTo(a.root, strings.Split(path, "/"), follow, 0)
}

func (a *archiveFiles) walkTo(at *node, parts []string, follow bool, depth int) (*node, error) {
	for i, part := range parts {
		switch part {
		case "", ".":
			continue
		case "..":
			if at.parent != nil {
				at = at.parent
			}
			continue
		}
		next := at.children[part]
		if next == nil {
			return nil, os.ErrNotExist
		}
		if next.link != "" && (follow || i < len(parts)-1) {
			if depth > 40 {
				return nil, os.ErrNotExist
			}
			from := at
			if strings.HasPrefix(next.link, "/") {
				from = a.root
			}
			target, err := a.walkTo(from, strings.Split(next.link, "/"), true, depth+1)
			if err != nil {
				return nil, err
			}
			next = target
		}
		at = next
	}
	return at, nil
}

func (a *archiveFiles) Lstat(path string) (os.FileInfo, error) {
	found, err := a.lookup(path, false)
	if err != nil {
		return nil, err
	}
	return found.stat(), nil
}

func (a *archiveFiles) Stat(path string) (os.FileInfo, error) {
	found, err := a.lookup(path, true)
	if err != nil {
		return nil, err
	}
	info := found.stat().(nodeInfo)
	info.name = slashpath.Base(path)
	return info, nil
}

func (a *archiveFiles) ReadDir(path string) ([]os.FileInfo, error) {
	found, err := a.lookup(path, true)
	if err != nil {
		return nil, err
	}
	if !found.dir() {
		return nil, fail("Not a directory")
	}
	result := make([]os.FileInfo, 0, len(found.children))
	for _, child := range found.children {
		result = append(result, child.stat())
	}
	sort.Slice(result, func(i, j int) bool { return result[i].(nodeInfo).order < result[j].(nodeInfo).order })
	return result, nil
}

func (a *archiveFiles) follow(dir string, entries []os.FileInfo) []os.FileInfo {
	result := make([]os.FileInfo, len(entries))
	for i, info := range entries {
		result[i] = info
		if info.Mode()&os.ModeSymlink != 0 {
			if target, err := a.Stat(a.join(dir, info.Name())); err == nil {
				result[i] = target
			}
		}
	}
	return result
}

// openNode: egy fájl tartalma elölről.
func (a *archiveFiles) openNode(n *node) (io.ReadCloser, error) {
	switch {
	case n.content != nil:
		return n.content()
	case n.index < 0:
		return io.NopCloser(strings.NewReader("")), nil
	case a.reader == nil:
		return nil, fail("The archive is closed")
	}
	index := n.index
	if target := a.entries[index].Target; target > 0 {
		index = target - 1
	}
	return a.openEntry(index)
}

func (a *archiveFiles) OpenFile(path string, flags int, perm os.FileMode) (fileHandle, error) {
	found, err := a.lookup(path, true)
	if flags&(os.O_WRONLY|os.O_RDWR) == 0 {
		if err != nil {
			return nil, err
		}
		if found.dir() {
			return nil, fail("Not a regular file")
		}
		return &streamHandle{open: func() (io.ReadCloser, error) { return a.openNode(found) }, info: found.stat()}, nil
	}

	if problem := a.readOnly(); problem != nil {
		return nil, problem
	}
	if err != nil && (!errors.Is(err, os.ErrNotExist) || flags&os.O_CREATE == 0) {
		return nil, err
	}
	if err == nil && (found.dir() || flags&os.O_EXCL != 0) {
		return nil, os.ErrExist
	}
	if err == nil && flags&(os.O_APPEND|os.O_TRUNC) == 0 { // csak azt nézik, hogy írható-e
		return &streamHandle{open: func() (io.ReadCloser, error) { return nil, os.ErrPermission }, info: found.stat()}, nil
	}
	file, problem := a.session.temporary()
	if problem != nil {
		return nil, problem
	}
	if err == nil && flags&os.O_APPEND != 0 {
		if problem := a.copyNode(found, file); problem != nil {
			file.Close()
			return nil, problem
		}
	}
	if err != nil {
		parent, problem := a.lookup(a.dir(path), true)
		if problem != nil || !parent.dir() {
			file.Close()
			return nil, os.ErrNotExist
		}
		found = a.attach(parent, a.base(path), &node{mode: perm.Perm()})
	}
	name := file.Name()
	found.content = func() (io.ReadCloser, error) { return os.Open(name) }
	found.info, found.item = nil, a.session.item
	found.stamp = time.Now().Truncate(time.Second)
	a.changed = true
	return &stagedFile{file, found}, nil
}

func (a *archiveFiles) copyNode(n *node, into io.Writer) error {
	source, err := a.openNode(n)
	if err != nil {
		return err
	}
	defer source.Close()
	_, err = io.Copy(into, source)
	return err
}

// attach: új tétel a fában; ami ilyen néven volt, annak a helyére lép.
func (a *archiveFiles) attach(parent *node, name string, item *node) *node {
	a.added++
	item.name, item.parent, item.index, item.added, item.item = name, parent, -1, a.added, a.session.item
	if item.stamp.IsZero() {
		item.stamp = time.Now()
	}
	parent.children[name] = item
	parent.implied = false // mostantól akkor is megmarad, ha kiürül
	a.changed = true
	return item
}

func (a *archiveFiles) detach(item *node) {
	delete(item.parent.children, item.name)
	if len(item.parent.children) == 0 {
		item.parent.implied = false
	}
	a.changed = true
}

// add: egy fájl vagy link felvétele. A tartalmát csak a kiíráskor olvassuk, nem készül róla átmeneti másolat.
func (a *archiveFiles) add(source filesystem, from string, info os.FileInfo, to string) error {
	if err := a.readOnly(); err != nil {
		return err
	}
	item := &node{mode: info.Mode().Perm(), stamp: info.ModTime(), info: info}
	if info.Mode()&os.ModeSymlink != 0 {
		link, err := source.Readlink(from)
		if err != nil {
			return err
		}
		item.mode, item.link = 0o777|os.ModeSymlink, link
	} else if archive, inside := source.(*archiveFiles); inside {
		found, err := archive.lookup(from, true)
		if err != nil {
			return err
		}
		if !found.mode.IsRegular() || found.dir() {
			return fail("Not a regular file")
		}
		copied := *found // az eredetit közben átírhatják vagy törölhetik
		item.size = found.size
		item.content = func() (io.ReadCloser, error) { return archive.openNode(&copied) }
	} else {
		file, target, err := openFile(source, from) // most derüljön ki, ha nem olvasható
		if err != nil {
			return err
		}
		file.Close()
		item.size = target.Size()
		item.content = func() (io.ReadCloser, error) {
			file, _, err := openFile(source, from)
			return file, err
		}
	}
	parent, err := a.lookup(a.dir(to), true)
	if err != nil {
		return err
	}
	a.attach(parent, a.base(to), item)
	return nil
}

func (a *archiveFiles) Mkdir(path string, perm os.FileMode) error {
	if err := a.readOnly(); err != nil {
		return err
	}
	if _, err := a.lookup(path, false); err == nil {
		return os.ErrExist
	}
	parent, err := a.lookup(a.dir(path), true)
	if err != nil {
		return err
	}
	if !parent.dir() {
		return fail("Not a directory")
	}
	a.attach(parent, a.base(path), &node{children: map[string]*node{}, mode: perm.Perm() | 0o700})
	return nil
}

func (a *archiveFiles) MkdirAll(path string) error {
	if found, err := a.lookup(path, true); err == nil {
		if !found.dir() {
			return fail("Not a directory")
		}
		return nil
	}
	if err := a.MkdirAll(a.dir(path)); err != nil {
		return err
	}
	return a.Mkdir(path, 0o755)
}

func (a *archiveFiles) Remove(path string) error {
	if err := a.readOnly(); err != nil {
		return err
	}
	found, err := a.lookup(path, false)
	if err != nil {
		return err
	}
	if found.parent == nil {
		return fail("The root of the archive can't be deleted")
	}
	if len(found.children) > 0 {
		return fail("The directory is not empty")
	}
	a.detach(found)
	return nil
}

func (a *archiveFiles) Rename(from, to string) error {
	if err := a.readOnly(); err != nil {
		return err
	}
	item, err := a.lookup(from, false)
	if err != nil {
		return err
	}
	parent, err := a.lookup(a.dir(to), true)
	if err != nil {
		return err
	}
	if item.parent == nil || !parent.dir() {
		return errInvalidPath
	}
	for at := parent; at != nil; at = at.parent {
		if at == item {
			return fail("You can't move a directory into itself")
		}
	}
	name := a.base(to)
	if existing := parent.children[name]; existing != nil && existing != item && existing.dir() {
		return fail("A directory with this name already exists")
	}
	a.detach(item)
	item.name, item.parent = name, parent
	parent.children[name] = item
	a.changed = true
	return nil
}

func (a *archiveFiles) Chmod(path string, mode os.FileMode) error {
	return a.touch(path, func(n *node) { n.mode = n.mode&^0o777 | mode.Perm() })
}

func (a *archiveFiles) Chtimes(path string, stamp time.Time) error {
	return a.touch(path, func(n *node) { n.stamp = stamp })
}

func (a *archiveFiles) touch(path string, change func(n *node)) error {
	if err := a.readOnly(); err != nil {
		return err
	}
	found, err := a.lookup(path, true)
	if err != nil {
		return err
	}
	change(found)
	found.touched, found.implied = true, false
	a.changed = true
	return nil
}

func (a *archiveFiles) Symlink(target, path string) error {
	if err := a.readOnly(); err != nil {
		return err
	}
	if _, err := a.lookup(path, false); err == nil {
		return os.ErrExist
	}
	parent, err := a.lookup(a.dir(path), true)
	if err != nil {
		return err
	}
	a.attach(parent, a.base(path), &node{mode: 0o777 | os.ModeSymlink, link: target})
	return nil
}

func (a *archiveFiles) Readlink(path string) (string, error) {
	found, err := a.lookup(path, false)
	if err != nil {
		return "", err
	}
	if found.link == "" {
		return "", fail("Not a link")
	}
	return found.link, nil
}

// Truncate: a félbemaradt hozzáfűzés visszavonása.
func (a *archiveFiles) Truncate(path string, size int64) error {
	found, err := a.lookup(path, true)
	if err != nil {
		return err
	}
	if found.content == nil || size > found.size {
		return errInvalidPath
	}
	whole := found.content
	found.content = func() (io.ReadCloser, error) {
		stream, err := whole()
		if err != nil {
			return nil, err
		}
		return tarEntry{io.LimitReader(stream, size), func() { stream.Close() }}, nil
	}
	found.size = size
	return nil
}

func (a *archiveFiles) RealPath(path string) (string, error) {
	found, err := a.lookup(path, true)
	if err != nil {
		return "", err
	}
	return "/" + found.path(), nil
}

func (a *archiveFiles) join(parts ...string) string { return slashpath.Join(parts...) }
func (a *archiveFiles) dir(path string) string      { return slashpath.Dir(path) }
func (a *archiveFiles) base(path string) string     { return slashpath.Base(path) }
func (a *archiveFiles) clean(path string) string    { return slashpath.Clean("/" + path) }
func (a *archiveFiles) client(path string) string   { return a.label + strings.TrimSuffix(path, "/") }
func (a *archiveFiles) validName(name string) bool  { return validName(name) }
func (a *archiveFiles) samePath(x, y string) bool   { return x == y }
func (a *archiveFiles) hasPathPrefix(path, folder string) bool {
	return path == folder || strings.HasPrefix(path, strings.TrimSuffix(folder, "/")+"/")
}
func (a *archiveFiles) sameDevice(from, toDir string) bool          { return true }
func (a *archiveFiles) hardLinkKey(info os.FileInfo) (string, bool) { return "", false }
func (a *archiveFiles) keepOwner(path string, info os.FileInfo)     {}
func (a *archiveFiles) pseudo(path string) bool                     { return false }
func (a *archiveFiles) crossDevice(error) bool                      { return false }

// ------------------------------------------------------------------ Fájlok az archívumban

// streamHandle: a kibontás csak előre megy; ha vissza kell lépni, elölről kezdi.
type streamHandle struct {
	open   func() (io.ReadCloser, error)
	info   os.FileInfo
	stream io.ReadCloser
	at     int64 // eddig olvastuk ki
	wanted int64 // innen kell a következő
}

func (h *streamHandle) Stat() (os.FileInfo, error) { return h.info, nil }

func (h *streamHandle) Close() error {
	if h.stream == nil {
		return nil
	}
	err := h.stream.Close()
	h.stream = nil
	return err
}

func (h *streamHandle) Write([]byte) (int, error) { return 0, os.ErrPermission }

func (h *streamHandle) Seek(offset int64, whence int) (int64, error) {
	switch whence {
	case io.SeekCurrent:
		offset += h.wanted
	case io.SeekEnd:
		offset += h.info.Size()
	}
	if offset < 0 {
		return h.wanted, errors.New("negative position")
	}
	h.wanted = offset
	return offset, nil
}

func (h *streamHandle) Read(data []byte) (int, error) {
	if h.stream != nil && h.at > h.wanted {
		h.Close()
	}
	if h.stream == nil {
		stream, err := h.open()
		if err != nil {
			return 0, archiveProblem(err)
		}
		h.stream, h.at = stream, 0
	}
	if h.at < h.wanted {
		skipped, err := io.CopyN(io.Discard, h.stream, h.wanted-h.at)
		h.at += skipped
		if err != nil {
			return 0, archiveProblem(err)
		}
	}
	count, err := h.stream.Read(data)
	h.at += int64(count)
	h.wanted = h.at
	return count, archiveProblem(err)
}

func (h *streamHandle) ReadAt(data []byte, offset int64) (int, error) {
	h.wanted = offset
	count, err := io.ReadFull(h, data)
	if err == io.ErrUnexpectedEOF {
		err = io.EOF
	}
	return count, err
}

// stagedFile: egy új tartalom, amíg az archívum el nem készül, átmeneti fájlban.
type stagedFile struct {
	*os.File
	item *node
}

func (f *stagedFile) Close() error {
	if info, err := f.File.Stat(); err == nil {
		f.item.size = info.Size()
	}
	return f.File.Close()
}

// bulkAction: sok fájl egyetlen válaszban, a kért sorrendben: mindegyik előtt egy JSON-sor (size, time, vagy
// error), utána a tartalma. Archívumból így egyszeri végigolvasással lehet másik gépre másolni.
func bulkAction(q request) error {
	var paths []string
	if err := q.list(&paths); err != nil {
		return err
	}
	for _, path := range paths { // amíg még jelszót lehet kérni
		fs, native, err := q.archives.resolve(path, asFile)
		if errors.As(err, new(passwordError)) || errors.As(err, new(loginError)) {
			return err
		}
		if archive, inside := fs.(*archiveFiles); inside && err == nil {
			if found, err := archive.lookup(native, true); err == nil {
				if err := archive.readable(found); err != nil {
					return err
				}
			}
		}
	}
	q.w.Header().Set("Content-Type", "application/octet-stream")
	header := func(fields map[string]any) error {
		data, _ := json.Marshal(fields)
		_, err := q.w.Write(append(data, '\n'))
		return err
	}
	for _, path := range paths {
		sent := false
		err := func() error {
			fs, native, err := q.archives.resolve(path, asFile)
			if err != nil {
				return err
			}
			file, info, err := openFile(fs, native)
			if err != nil {
				return err
			}
			defer file.Close()
			first := make([]byte, 64<<10)
			count, err := file.Read(first)
			if err != nil && err != io.EOF {
				return err
			}
			sent = true
			if err := header(map[string]any{"from": path, "size": info.Size(), "time": info.ModTime().Unix()}); err != nil {
				return err
			}
			rest := io.LimitReader(io.MultiReader(bytes.NewReader(first[:count]), file), info.Size())
			written, err := io.Copy(q.w, rest)
			if err == nil && written != info.Size() {
				err = io.ErrUnexpectedEOF
			}
			return err
		}()
		if err != nil && sent {
			return nil // a rövidebb válaszból a Commander tudja, hogy megszakadt
		}
		if err != nil && header(map[string]any{"from": path, "error": explain(err)}) != nil {
			return nil
		}
	}
	return nil
}
