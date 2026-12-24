package main

// Az archívum módosítása: mindig új fájl készül mellé, a régi tételek kibontás nélkül kerülnek át (zip), és
// csak a teljes, hibátlan fájl lép a régi helyére.

import (
	"archive/tar"
	"archive/zip"
	"bufio"
	"compress/gzip"
	"errors"
	"io"
	"os"
	slashpath "path"
	"regexp"
	"sort"
	"strings"
	"sync"
	"time"
	"unicode/utf8"

	"github.com/klauspost/compress/zstd"
	"github.com/ulikunitz/xz"
)

// commitState: hol tart a kiírás. item: az új fájl tétele a műveletben, vagy -1, amíg a régieket visszük át.
type commitState struct {
	label       string
	item        int
	bytes       int64
	done, total int64
}

type commitProgress func(commitState) error

var commitLocks sync.Map // archívumonként egyszerre egy írás

type archiveWriter interface {
	keep(index int, name string, n *node) error
	add(name string, n *node, content io.Reader) error
	Close() error
}

func (a *archiveFiles) commit(progress commitProgress) error {
	if !a.changed {
		return nil
	}
	if err := a.readOnly(); err != nil {
		return err
	}
	lock, _ := commitLocks.LoadOrStore(a.label, &sync.Mutex{})
	lock.(*sync.Mutex).Lock()
	defer lock.(*sync.Mutex).Unlock()

	state := commitState{label: a.label, item: -1}
	if a.opened != nil {
		state.total = a.opened.Size()
	}
	report := func() error {
		if err := a.session.ctx.Err(); err != nil {
			return errAborted
		}
		if progress != nil {
			return progress(state)
		}
		return nil
	}
	if err := report(); err != nil {
		return err
	}

	dir := a.host.dir(a.file)
	if err := a.host.MkdirAll(dir); err != nil {
		return fail("Can't create the directory: " + explain(err))
	}
	temporary := a.host.join(dir, ".commander-"+randomHex(6))
	output, err := a.host.OpenFile(temporary, os.O_WRONLY|os.O_CREATE|os.O_EXCL, 0o600)
	if err != nil {
		return err
	}
	defer a.host.Remove(temporary) // ha kész, már más a neve
	buffered := bufio.NewWriterSize(output, 1<<20)
	if a.kind.container == "zip" || a.kind.container == "tar" {
		err = a.write(buffered, &state, report)
	} else {
		err = a.writeWithTool(buffered, &state, report)
	}
	if err == nil {
		err = buffered.Flush()
	}
	if closed := output.Close(); err == nil && closed != nil {
		err = writeProblem(closed)
	}
	if err != nil {
		return err
	}

	a.release() // Windowson nyitott fájlt nem lehet lecserélni
	now, err := a.host.Stat(a.file)
	if a.opened == nil {
		if err == nil {
			return errArchiveChanged
		}
		_ = a.host.Chmod(temporary, 0o644)
	} else {
		if err != nil || now.Size() != a.opened.Size() || !now.ModTime().Equal(a.opened.ModTime()) {
			return errArchiveChanged
		}
		_ = a.host.Chmod(temporary, a.opened.Mode().Perm())
		a.host.keepOwner(temporary, a.opened)
	}
	if err := a.host.Rename(temporary, a.file); err != nil {
		return err
	}
	a.changed = false
	return nil
}

var errArchiveChanged = fail("The archive was changed by another program meanwhile; nothing was written")

// write: a megmaradó tételek a régi sorrendben, utánuk az újak.
func (a *archiveFiles) write(output io.Writer, state *commitState, report func() error) error {
	kept := map[int]*node{}
	added := []*node{}
	var collect func(n *node)
	collect = func(n *node) {
		switch {
		case n.index >= 0 && n.content == nil:
			kept[n.index] = n
		case n.parent != nil && !n.implied:
			added = append(added, n)
		}
		for _, child := range n.children {
			collect(child)
		}
	}
	collect(a.root)
	sort.Slice(added, func(i, j int) bool { return added[i].order() < added[j].order() })

	var writer archiveWriter
	var err error
	if a.kind.container == "zip" {
		password := ""
		if len(added) > 0 {
			if password, err = a.sealing(); err != nil {
				return err
			}
		}
		writer = newZipWriter(a, output, password)
	} else if writer, err = newTarWriter(a, output, kept); err != nil {
		return err
	}
	step := func(count int64) error {
		state.done = min(state.done+count, max(state.total, 0))
		return report()
	}
	if w, isZip := writer.(*zipWriter); isZip {
		w.step = step
	} else {
		writer.(*tarWriter).step = step
	}
	for index, entry := range a.entries {
		n := kept[index]
		if n == nil && !entry.Skip {
			if err := writer.keep(index, "", nil); err != nil {
				return archiveProblem(err)
			}
			continue
		}
		if err := writer.keep(index, "", n); err != nil {
			return archiveProblem(err)
		}
	}
	for _, n := range added {
		state.item, state.bytes = n.item, 0
		if err := report(); err != nil {
			return err
		}
		if err := a.writeNew(writer, n, state, report); err != nil {
			if errors.Is(err, errAborted) || errors.As(err, new(passwordError)) {
				return err
			}
			return fail(n.path() + ": " + explain(err))
		}
	}
	return writer.Close()
}

func (a *archiveFiles) writeNew(writer archiveWriter, n *node, state *commitState, report func() error) error {
	name := n.path()
	if n.dir() || n.link != "" {
		return writer.add(name, n, nil)
	}
	source, err := a.openNode(n)
	if err != nil {
		return archiveProblem(err)
	}
	defer source.Close()
	return writer.add(name, n, &countingReader{source, func(count int) error {
		state.bytes += int64(count)
		return report()
	}})
}

type countingReader struct {
	io.Reader
	report func(count int) error
}

func (r *countingReader) Read(data []byte) (int, error) {
	count, err := r.Reader.Read(data)
	if problem := r.report(count); problem != nil {
		return count, problem
	}
	return count, err
}

// ------------------------------------------------------------------ zip

type zipWriter struct {
	archive  *archiveFiles
	out      *zip.Writer
	password string // az új tételekhez; "", ha nem kell titkosítani
	step     func(int64) error
}

func newZipWriter(a *archiveFiles, output io.Writer, password string) *zipWriter {
	w := &zipWriter{archive: a, out: zip.NewWriter(output), password: password}
	if old, found := a.reader.(*zipReader); found {
		_ = w.out.SetComment(old.Comment)
	}
	return w
}

func (w *zipWriter) keep(index int, _ string, n *node) error {
	if n == nil {
		return nil
	}
	f := w.archive.reader.(*zipReader).File[index]
	header := f.FileHeader
	header.Extra = dropExtra(header.Extra, 0x0001) // a zip64 méreteit az író maga teszi hozzá
	if path := n.path(); path != w.archive.entries[index].Name {
		header.Name = path
		if n.dir() {
			header.Name += "/"
		}
		header.Extra = dropExtra(header.Extra, 0x7075) // a régi név UTF-8-ban
		header.Flags &^= 0x800
		if !ascii(header.Name) {
			header.Flags |= 0x800
		}
	}
	if n.touched {
		// Csak az idő és a jogok mezői változnak, a tartalom nem.
		stamp := n.stamp.Local()
		header.ModifiedDate, header.ModifiedTime = dosTime(stamp)
		header.Extra = append(dropExtra(header.Extra, 0x5455, 0x000a, 0x5855, 0x000d), unixTime(stamp)...)
		mode := n.mode
		if n.dir() {
			mode |= os.ModeDir
		}
		header.SetMode(mode)
	}
	source, err := f.OpenRaw()
	if err != nil {
		return err
	}
	target, err := w.out.CreateRaw(&header)
	if err != nil {
		return err
	}
	if strings.HasSuffix(header.Name, "/") {
		return w.step(0)
	}
	_, err = io.Copy(target, &countingReader{source, func(count int) error { return w.step(int64(count)) }})
	return err
}

func dropExtra(extra []byte, unwanted ...int) []byte {
	result := []byte{}
	for len(extra) >= 4 {
		id, end := int(extra[0])|int(extra[1])<<8, 4+(int(extra[2])|int(extra[3])<<8)
		if end > len(extra) {
			break
		}
		wanted := true
		for _, other := range unwanted {
			wanted = wanted && id != other
		}
		if wanted {
			result = append(result, extra[:end]...)
		}
		extra = extra[end:]
	}
	return result
}

func dosTime(t time.Time) (date, clock uint16) {
	if t.Year() < 1980 {
		return 1<<5 | 1, 0
	}
	return uint16(t.Day() + int(t.Month())<<5 + (t.Year()-1980)<<9), uint16(t.Second()/2 + t.Minute()<<5 + t.Hour()<<11)
}

func unixTime(t time.Time) []byte {
	seconds := uint32(t.Unix())
	return []byte{0x55, 0x54, 5, 0, 1, byte(seconds), byte(seconds >> 8), byte(seconds >> 16), byte(seconds >> 24)}
}

func ascii(text string) bool {
	for i := 0; i < len(text); i++ {
		if text[i] >= utf8.RuneSelf {
			return false
		}
	}
	return true
}

// packed: ami már tömörített, azt fölösleges újra tömöríteni.
var packed = regexp.MustCompile(`(?i)\.(zip|7z|rar|gz|tgz|bz2|xz|txz|zst|jpe?g|png|gif|webp|avif|heic|mp3|m4a|aac|ogg|opus|flac|mp4|m4v|mkv|webm|mov|avi|docx|xlsx|pptx|odt|ods|odp|jar|apk|woff2?)$`)

func (w *zipWriter) add(name string, n *node, content io.Reader) error {
	header := &zip.FileHeader{Name: name, Modified: n.stamp.Local().Truncate(time.Second), Method: zip.Deflate}
	mode := n.mode
	if n.dir() {
		header.Name += "/"
		mode |= os.ModeDir
	}
	header.SetMode(mode)
	if n.dir() || n.link != "" || n.size == 0 || packed.MatchString(name) {
		header.Method = zip.Store
	}
	if w.password != "" && !n.dir() {
		if n.link != "" {
			content = strings.NewReader(n.link)
		} else if n.size == 0 {
			content = strings.NewReader("")
		}
		return w.addLocked(header, content)
	}
	target, err := w.out.CreateHeader(header)
	if err != nil || n.dir() {
		return err
	}
	if n.link != "" {
		_, err = io.WriteString(target, n.link)
		return err
	}
	_, err = io.Copy(target, content)
	return err
}

func (w *zipWriter) Close() error { return w.out.Close() }

// ------------------------------------------------------------------ tar

type tarWriter struct {
	archive *archiveFiles
	out     *tar.Writer
	packer  io.WriteCloser // nil, ha nincs tömörítve
	old     *tar.Reader
	input   io.Closer
	kept    map[int]*node
	moved   map[int]string // egy tétel tartalma ezen a néven van az új archívumban (a kemény linkekhez)
	step    func(int64) error
}

func newTarWriter(a *archiveFiles, output io.Writer, kept map[int]*node) (*tarWriter, error) {
	w := &tarWriter{archive: a, kept: kept, moved: map[int]string{}}
	var err error
	switch a.kind.packing {
	case "gz":
		w.packer = gzip.NewWriter(output)
	case "xz":
		w.packer, err = xz.NewWriter(output)
	case "zst":
		w.packer, err = zstd.NewWriter(output)
	}
	if err != nil {
		return nil, err
	}
	if w.packer != nil {
		output = w.packer
	}
	w.out = tar.NewWriter(output)
	if a.reader != nil {
		input, err := a.reader.(*tarReader).stream()
		if err != nil {
			return nil, archiveProblem(err)
		}
		w.input, w.old = input, tar.NewReader(input)
	}
	return w, nil
}

func (w *tarWriter) keep(index int, _ string, n *node) error {
	header, err := w.old.Next()
	if err != nil && !errors.Is(err, tar.ErrInsecurePath) {
		if err == io.EOF {
			err = io.ErrUnexpectedEOF
		}
		return err
	}
	entry := w.archive.entries[index]
	size := header.Size
	if n == nil && !entry.Skip {
		// Törölték; ha egy megmaradó kemény link erre mutat, a tartalom annak a nevén megy tovább.
		heir := w.heir(index)
		if heir == nil {
			return w.step(size)
		}
		n = heir
		entry = archiveEntry{}
		w.moved[index] = n.path()
		delete(w.kept, n.index)
	} else if entry.Target > 0 {
		if name, found := w.moved[entry.Target-1]; found {
			header.Linkname = name
		}
	}
	if n != nil {
		if path := n.path(); path != entry.Name {
			header.Name = path
			if n.dir() {
				header.Name += "/"
			}
			if entry.Target == 0 {
				w.moved[index] = path
			}
		}
		if n.touched {
			header.Mode = header.Mode&^0o777 | int64(n.mode.Perm())
			header.ModTime = n.stamp
		}
	}
	if header.Typeflag == tar.TypeGNUSparse {
		header.Typeflag = tar.TypeReg
		header.Format = tar.FormatUnknown
	}
	if err := w.out.WriteHeader(header); err != nil {
		header.Format = tar.FormatUnknown // a hosszabb név vagy az új idő a régi formátumba nem fér bele
		if err := w.out.WriteHeader(header); err != nil {
			return err
		}
	}
	_, err = io.Copy(w.out, &countingReader{w.old, func(count int) error { return w.step(int64(count)) }})
	return err
}

// heir: a törölt tételre mutató első megmaradó kemény link.
func (w *tarWriter) heir(index int) *node {
	first := -1
	for other, n := range w.kept {
		if n != nil && w.archive.entries[other].Target == index+1 && (first < 0 || other < first) {
			first = other
		}
	}
	return w.kept[first]
}

func (w *tarWriter) add(name string, n *node, content io.Reader) error {
	header := &tar.Header{}
	if n.info != nil { // a tulajdonos is megmarad
		if full, err := tar.FileInfoHeader(n.info, n.link); err == nil {
			header.Uid, header.Gid, header.Uname, header.Gname = full.Uid, full.Gid, full.Uname, full.Gname
		}
	}
	header.Name, header.Mode, header.ModTime, header.Size = name, int64(n.mode.Perm()), n.stamp, n.size
	switch {
	case n.dir():
		header.Typeflag, header.Name, header.Size = tar.TypeDir, name+"/", 0
	case n.link != "":
		header.Typeflag, header.Linkname, header.Size = tar.TypeSymlink, n.link, 0
	default:
		header.Typeflag = tar.TypeReg
	}
	if err := w.out.WriteHeader(header); err != nil || header.Typeflag != tar.TypeReg {
		return err
	}
	written, err := io.Copy(w.out, content)
	if errors.Is(err, tar.ErrWriteTooLong) || (err == nil && written != n.size) {
		return fail("The file changed while it was being packed")
	}
	return err
}

func (w *tarWriter) Close() error {
	if w.input != nil {
		w.input.Close()
	}
	if err := w.out.Close(); err != nil {
		return err
	}
	if w.packer != nil {
		return w.packer.Close()
	}
	return nil
}

// ------------------------------------------------------------------ Máshonnan érkező fájlok

// Ha a fájlok másik gépről jönnek, a Commander előbb egy átmeneti mappába tölti fel őket az archívum mellé,
// és onnan kerülnek be egyszerre; így az archívumot nem kell fájlonként újraírni.
var stagingName = regexp.MustCompile(`^\.commander-pack-[0-9a-f]{24}$`)

func stagingFolder(q request) (filesystem, string, error) {
	fs, path, err := mustResolve(q.text("staged"))
	if err != nil {
		return nil, "", err
	}
	if !stagingName.MatchString(fs.base(path)) {
		return nil, "", fail("Invalid parameter: staged")
	}
	return fs, path, nil
}

// packAction: az átmeneti mappa tartalma az archívumba, a meglévő fájlokat lecserélve.
func packAction(q request) error {
	staged, folder, err := stagingFolder(q)
	if err != nil {
		return err
	}
	target, _, err := q.archives.resolve(q.text("path")+"/", asTarget)
	if err != nil {
		return err
	}
	archive, inside := target.(*archiveFiles)
	if !inside {
		return fail("Not an archive")
	}
	if _, err := archive.sealing(); err != nil {
		return err
	}
	stream := startStream(q)
	err = func() error {
		var fill func(from, to string) error
		fill = func(from, to string) error {
			entries, err := staged.ReadDir(from)
			if err != nil {
				return err
			}
			if err := archive.MkdirAll(to); err != nil {
				return err
			}
			for _, info := range entries {
				source, result := staged.join(from, info.Name()), slashpath.Join(to, info.Name())
				if info.IsDir() {
					err = fill(source, result)
				} else if isDirectory(archive, result) {
					err = fail("A directory with this name already exists")
				} else {
					err = archive.add(staged, source, info, result)
				}
				if err != nil {
					return err
				}
			}
			return nil
		}
		if err := fill(folder, "/"); err != nil {
			return err
		}
		return q.archives.commit(commitReporter(stream))
	}()
	removeAll(staged, folder)
	forgetStaging(staged, staged.dir(folder))
	if errors.Is(err, errAborted) {
		return nil
	}
	if err != nil {
		_ = stream.send(map[string]any{"failed": explain(err)})
		return nil
	}
	_ = stream.send(map[string]any{"done": true})
	return nil
}

// commitReporter: a kiírás állása a Commandernek; a kapcsolat bontása megállítja.
func commitReporter(stream *streamWriter) commitProgress {
	last := time.Time{}
	return func(state commitState) error {
		if time.Since(last) < reportEvery {
			return nil
		}
		last = time.Now()
		if state.item >= 0 {
			return stream.send(map[string]any{"at": state.item, "bytes": state.bytes})
		}
		return stream.send(map[string]any{"archive": state.label, "bytes": state.done, "size": state.total})
	}
}

func removeAll(fs filesystem, path string) {
	if isDirectory(fs, path) {
		entries, _ := fs.ReadDir(path)
		for _, info := range entries {
			removeAll(fs, fs.join(path, info.Name()))
		}
	}
	_ = fs.Remove(path)
}

// forgetStaging: ha a böngészőt közben bezárták, az átmeneti mappa ott maradt.
func forgetStaging(fs filesystem, dir string) {
	entries, _ := fs.ReadDir(dir)
	for _, info := range entries {
		if info.IsDir() && stagingName.MatchString(info.Name()) && time.Since(info.ModTime()) > 24*time.Hour {
			removeAll(fs, fs.join(dir, info.Name()))
		}
	}
}
