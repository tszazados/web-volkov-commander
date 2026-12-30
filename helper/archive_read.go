package main

// A tömörített fájlok olvasása. Mindegyik fajtából a tételek listája kell, és hogy egy tétel tartalmát ki
// tudjuk bontani. Amelyik csak elölről olvasható (tar, rar), ott a legutóbbi helyet megjegyezzük: ha a tételek
// az archívum sorrendjében jönnek, egyszer kell végigmenni rajta.

import (
	"archive/tar"
	"archive/zip"
	"bufio"
	"bytes"
	"compress/bzip2"
	"compress/gzip"
	"context"
	"errors"
	"hash"
	"hash/crc32"
	"io"
	iofs "io/fs"
	"os"
	slashpath "path"
	"regexp"
	"strconv"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/bodgit/sevenzip"
	"github.com/klauspost/compress/zstd"
	"github.com/nwaples/rardecode/v2"
	"github.com/ulikunitz/xz"
	"golang.org/x/text/encoding/charmap"
)

type archiveKind struct {
	container string // zip, tar, 7z, rar, iso, vagy single: egyetlen tömörített fájl
	packing   string // a tar és a single tömörítése: gz, bz2, xz, zst, vagy semmi
}

// writable: írni a zip és a tar fajtáit tudjuk (a bz2-höz nincs tömörítő).
func (k archiveKind) writable() bool {
	return k.container == "zip" || (k.container == "tar" && k.packing != "bz2")
}

type archiveReader interface {
	entries() ([]archiveEntry, error)
	open(index int) (io.ReadCloser, error)
	Close()
}

var newArchiveName = regexp.MustCompile(`(?i)\.(?:zip|cbz|7z|cb7|rar|cbr|(?:tar|tar\.gz|tgz|tar\.xz|txz|tar\.zst|tzst))$`)

// creatable: ilyen nevű új archívumot tudunk készíteni.
func creatable(name string) bool { return newArchiveName.MatchString(name) }

// kindByName: a kiterjesztés szerinti fajta.
func kindByName(name string) archiveKind {
	name = strings.ToLower(name)
	for _, suffix := range []struct{ end, container, packing string }{
		{".tar", "tar", ""}, {".tar.gz", "tar", "gz"}, {".tgz", "tar", "gz"}, {".tar.bz2", "tar", "bz2"}, {".tbz2", "tar", "bz2"}, {".tbz", "tar", "bz2"},
		{".tar.xz", "tar", "xz"}, {".txz", "tar", "xz"}, {".tar.zst", "tar", "zst"}, {".tzst", "tar", "zst"},
		{".gz", "single", "gz"}, {".bz2", "single", "bz2"}, {".xz", "single", "xz"}, {".zst", "single", "zst"},
		{".7z", "7z", ""}, {".cb7", "7z", ""}, {".rar", "rar", ""}, {".cbr", "rar", ""}, {".iso", "iso", ""},
	} {
		if strings.HasSuffix(name, suffix.end) {
			return archiveKind{suffix.container, suffix.packing}
		}
	}
	return archiveKind{"zip", ""}
}

// kindOf: a tartalom szerinti fajta; a név csak akkor dönt, ha a tartalomból nem derül ki.
func kindOf(name string, head []byte) archiveKind {
	named := kindByName(name)
	starts := func(magic string) bool { return bytes.HasPrefix(head, []byte(magic)) }
	packing := ""
	switch {
	case starts("PK\x03\x04"), starts("PK\x05\x06"):
		return archiveKind{"zip", ""}
	case starts("7z\xbc\xaf\x27\x1c"):
		return archiveKind{"7z", ""}
	case starts("Rar!\x1a\x07"):
		return archiveKind{"rar", ""}
	case starts("\x1f\x8b"):
		packing = "gz"
	case starts("BZh"):
		packing = "bz2"
	case starts("\xfd7zXZ\x00"):
		packing = "xz"
	case starts("\x28\xb5\x2f\xfd"):
		packing = "zst"
	case tarHeader(head):
		return archiveKind{"tar", ""}
	default:
		if named.container == "single" || named.packing != "" {
			return archiveKind{"", ""}
		}
		return named
	}
	if named.container == "tar" {
		return archiveKind{"tar", packing}
	}
	return archiveKind{"single", packing} // hogy tar van-e benne, kibontva derül ki
}

// tarHeader: egy tar első blokkja-e; az ellenőrző összege árulja el.
func tarHeader(block []byte) bool {
	if len(block) < 512 {
		return false
	}
	stored, err := strconv.ParseInt(strings.Trim(string(block[148:156]), " \x00"), 8, 64)
	if err != nil {
		return false
	}
	sum := int64(0)
	for i, char := range block[:512] {
		if i >= 148 && i < 156 {
			char = ' '
		}
		sum += int64(char)
	}
	return sum == stored
}

// archiveProblem: a könyvtárak hibái érthetően.
func archiveProblem(err error) error {
	switch {
	case err == nil, err == io.EOF, errors.Is(err, context.Canceled), errors.As(err, new(apiError)), errors.As(err, new(loginError)), errors.As(err, new(passwordError)):
		return err
	case errors.Is(err, zip.ErrAlgorithm):
		return fail("The file is packed with a method that isn't supported")
	case errors.Is(err, os.ErrPermission), errors.Is(err, os.ErrNotExist):
		return err
	}
	return fail("The archive is damaged or can't be read (" + strings.TrimPrefix(err.Error(), "rardecode: ") + ")")
}

// ------------------------------------------------------------------ Megnyitás

// watchedFile: az archívum fájlja; ha a Commander bontotta a kapcsolatot, az olvasás megáll.
type watchedFile struct {
	fileHandle
	ctx context.Context
}

func (f watchedFile) Read(data []byte) (int, error) {
	if err := f.ctx.Err(); err != nil {
		return 0, err
	}
	return f.fileHandle.Read(data)
}

func (f watchedFile) ReadAt(data []byte, offset int64) (int, error) {
	if err := f.ctx.Err(); err != nil {
		return 0, err
	}
	return f.fileHandle.ReadAt(data, offset)
}

const (
	blockSize  = 256 << 10
	blockCount = 64
)

// blockReader: hálózati fájl nagyobb darabokban, hogy a sok apró olvasás ne mind külön kérés legyen.
type blockReader struct {
	source io.ReaderAt
	blocks map[int64][]byte
	recent []int64
}

func (b *blockReader) ReadAt(data []byte, offset int64) (int, error) {
	done := 0
	for done < len(data) {
		number := (offset + int64(done)) / blockSize
		block, found := b.blocks[number]
		if !found {
			block = make([]byte, blockSize)
			count, err := b.source.ReadAt(block, number*blockSize)
			if err != nil && err != io.EOF {
				return done, err
			}
			block = block[:count]
			if len(b.recent) >= blockCount {
				delete(b.blocks, b.recent[0])
				b.recent = b.recent[1:]
			}
			b.blocks[number] = block
			b.recent = append(b.recent, number)
		}
		inside := int((offset + int64(done)) % blockSize)
		if inside >= len(block) {
			return done, io.EOF
		}
		done += copy(data[done:], block[inside:])
	}
	return done, nil
}

// openArchive: info nil, ha a fájl még nem létezik, és most készül.
func openArchive(s *archiveSession, host filesystem, file, label string, info os.FileInfo) (*archiveFiles, error) {
	a := &archiveFiles{session: s, host: host, file: file, label: label}
	if info == nil {
		a.kind = kindByName(file)
		a.root = buildTree(nil, time.Now())
		return a, nil
	}
	if real, err := host.RealPath(file); err == nil {
		a.file = real
	}
	a.opened = info

	open := func() (fileHandle, error) {
		handle, err := host.OpenFile(a.file, os.O_RDONLY, 0)
		if err != nil {
			return nil, err
		}
		return watchedFile{handle, s.ctx}, nil
	}
	if _, nested := host.(*archiveFiles); nested { // a belső archívumban ide-oda kell lépkedni: kibontjuk
		inner, err := open()
		if err != nil {
			return nil, err
		}
		defer inner.Close()
		copied, err := s.temporary()
		if err != nil {
			return nil, err
		}
		_, err = io.Copy(copied, inner)
		copied.Close()
		if err != nil {
			return nil, archiveProblem(err)
		}
		open = func() (fileHandle, error) {
			handle, err := os.Open(copied.Name())
			return watchedFile{handle, s.ctx}, err
		}
	}

	handle, err := open()
	if err != nil {
		return nil, err
	}
	head := make([]byte, 512)
	count, err := io.ReadFull(handle, head)
	if err != nil && err != io.EOF && err != io.ErrUnexpectedEOF {
		handle.Close()
		return nil, err
	}
	a.kind = kindOf(file, head[:count])
	if a.kind.container == "single" {
		handle.Close()
		stream, err := unpack(open, a.kind.packing)
		if err != nil {
			return nil, archiveProblem(err)
		}
		head := make([]byte, 512)
		count, _ := io.ReadFull(stream, head)
		stream.Close()
		if tarHeader(head[:count]) {
			a.kind.container = "tar"
		}
	}

	err = nil // a rövid fájl nem hiba
	var random io.ReaderAt = handle
	if _, remote := host.(remoteFiles); remote {
		random = &blockReader{source: handle, blocks: map[int64][]byte{}}
	}
	switch a.kind.container {
	case "zip":
		a.reader, err = newZipReader(handle, random, info.Size(), a.password())
	case "7z":
		a.reader, err = newSevenReader(handle, random, info.Size(), a.password())
		if err == nil && a.password() != "" {
			_, plain := sevenzip.NewReader(random, info.Size())
			a.hidden = plain != nil
		}
	case "iso":
		a.reader, err = newDiscReader(handle, random, info.Size())
	case "tar":
		handle.Close()
		a.reader = &tarReader{stream: func() (io.ReadCloser, error) { return unpack(open, a.kind.packing) }}
	case "rar":
		handle.Close()
		a.reader = &rarReader{host: host, file: a.file, first: open, password: a.password()}
		if a.password() != "" {
			plain := &rarReader{host: host, file: a.file, first: open}
			if plain.start() == nil {
				if _, err := plain.input.Next(); errors.Is(err, rardecode.ErrArchiveEncrypted) {
					a.hidden = true
				}
			} else {
				a.hidden = true
			}
			plain.Close()
		}
	case "single":
		handle.Close()
		name := slashpath.Base(label)
		name = name[:strings.LastIndexByte(name, '.')]
		a.reader = &singleReader{name: name, stamp: info.ModTime(), stream: func() (io.ReadCloser, error) { return unpack(open, a.kind.packing) }}
	default:
		handle.Close()
		return nil, fail("Not an archive, or it is damaged")
	}
	if err != nil {
		handle.Close()
		return nil, archiveProblem(a.problem(err, a.kind.container == "7z"))
	}
	if a.entries, err = indexed(a, info); err != nil {
		a.release()
		return nil, archiveProblem(a.problem(err, a.kind.container == "rar"))
	}
	a.root = buildTree(a.entries, info.ModTime())
	return a, nil
}

type unpackedStream struct {
	io.Reader
	close func()
}

func (s unpackedStream) Close() error {
	s.close()
	return nil
}

// unpack: a fájl kibontott tartalma; tömörítés nélkül maga a fájl (abban a tar ugrani is tud).
func unpack(open func() (fileHandle, error), packing string) (io.ReadCloser, error) {
	file, err := open()
	if err != nil {
		return nil, err
	}
	if packing == "" {
		return file, nil
	}
	input := bufio.NewReaderSize(file, 1<<20)
	result := unpackedStream{close: func() { file.Close() }}
	switch packing {
	case "gz":
		result.Reader, err = gzip.NewReader(input)
	case "bz2":
		result.Reader = bzip2.NewReader(input)
	case "xz":
		result.Reader, err = xz.NewReader(input)
	case "zst":
		var decoder *zstd.Decoder
		if decoder, err = zstd.NewReader(input); err == nil {
			result.Reader = decoder
			result.close = func() { decoder.Close(); file.Close() }
		}
	}
	if err != nil {
		file.Close()
		return nil, err
	}
	return result, nil
}

// plainMode: Windowson készült archívumban nincsenek valódi jogok.
func plainMode(dir bool) os.FileMode {
	if dir {
		return 0o755
	}
	return 0o644
}

// readLink: a zip és a 7z a link célját a fájl tartalmaként tárolja.
func readLink(open func() (io.ReadCloser, error)) string {
	stream, err := open()
	if err != nil {
		return ""
	}
	defer stream.Close()
	data, _ := io.ReadAll(io.LimitReader(stream, 4096))
	return string(data)
}

// ------------------------------------------------------------------ zip

type zipReader struct {
	file     io.Closer
	password string
	*zip.Reader
}

func newZipReader(file io.Closer, source io.ReaderAt, size int64, password string) (archiveReader, error) {
	reader, err := zip.NewReader(source, size)
	if err != nil && !errors.Is(err, zip.ErrInsecurePath) { // a neveket mi magunk tisztítjuk
		return nil, err
	}
	reader.RegisterDecompressor(12, func(r io.Reader) io.ReadCloser { return io.NopCloser(bzip2.NewReader(r)) })
	reader.RegisterDecompressor(93, zstd.ZipDecompressor())
	return &zipReader{file, password, reader}, nil
}

// zipName: a régi, nem UTF-8-as nevek a magyar DOS kódlapjával.
func zipName(f *zip.File) string {
	name := f.Name
	if !utf8.ValidString(name) {
		if decoded, err := charmap.CodePage852.NewDecoder().String(name); err == nil {
			name = decoded
		}
	}
	if !strings.Contains(name, "/") || f.CreatorVersion>>8 == 0 {
		name = strings.ReplaceAll(name, `\`, "/") // néhány windowsos program szabálytalanul így ír
	}
	return name
}

func (z *zipReader) entries() ([]archiveEntry, error) {
	result := make([]archiveEntry, len(z.File))
	for i, f := range z.File {
		name := zipName(f)
		entry := archiveEntry{Name: cleanName(name), Dir: strings.HasSuffix(name, "/"), Size: int64(f.UncompressedSize64), Mode: f.Mode(), Time: f.Modified, Locked: f.Flags&zipLocked != 0}
		if !hasUnixTime(f.Extra) {
			// Csak a DOS-os idő van meg: az helyi idő.
			m := f.Modified
			entry.Time = time.Date(m.Year(), m.Month(), m.Day(), m.Hour(), m.Minute(), m.Second(), 0, time.Local)
		}
		if creator := f.CreatorVersion >> 8; creator != 3 && creator != 19 {
			entry.Mode = plainMode(entry.Dir)
		}
		if entry.Mode&os.ModeSymlink != 0 && f.UncompressedSize64 <= 4096 {
			entry.Link = readLink(func() (io.ReadCloser, error) { return z.open(i) })
			entry.Size = 0
		}
		if entry.Mode.Perm() == 0 {
			entry.Mode |= plainMode(entry.Dir)
		}
		result[i] = entry
	}
	return result, nil
}

// hasUnixTime: van-e a tételnek időzónától független ideje.
func hasUnixTime(extra []byte) bool {
	for len(extra) >= 4 {
		id, size := int(extra[0])|int(extra[1])<<8, int(extra[2])|int(extra[3])<<8
		if id == 0x5455 || id == 0x000a || id == 0x000d || id == 0x5855 {
			return true
		}
		if size+4 > len(extra) {
			return false
		}
		extra = extra[size+4:]
	}
	return false
}

func (z *zipReader) open(index int) (io.ReadCloser, error) {
	if z.File[index].Flags&zipLocked != 0 {
		return openLockedZip(z.File[index], z.password)
	}
	return z.File[index].Open()
}

func (z *zipReader) Close() { z.file.Close() }

// ------------------------------------------------------------------ 7z

type sevenReader struct {
	file io.Closer
	*sevenzip.Reader
}

func newSevenReader(file io.Closer, source io.ReaderAt, size int64, password string) (archiveReader, error) {
	reader, err := sevenzip.NewReaderWithPassword(source, size, password)
	if err != nil {
		return nil, err
	}
	return &sevenReader{file, reader}, nil
}

func (z *sevenReader) entries() ([]archiveEntry, error) {
	guarded := sevenGuarded(z.Reader)
	result := make([]archiveEntry, len(z.File))
	for i, f := range z.File {
		info := f.FileInfo()
		entry := archiveEntry{Name: cleanName(f.Name), Dir: info.IsDir(), Size: int64(f.UncompressedSize), Mode: f.Mode(), Time: f.Modified}
		entry.Locked = f.UncompressedSize > 0 && !entry.Dir && guarded(f.Stream)
		if f.Attributes&0xf0000000 == 0 { // nincsenek benne unixos jogok
			entry.Mode = plainMode(entry.Dir)
		}
		if entry.Mode&os.ModeSymlink != 0 && f.UncompressedSize <= 4096 {
			entry.Link = readLink(func() (io.ReadCloser, error) { return z.open(i) })
			entry.Size = 0
		}
		result[i] = entry
	}
	return result, nil
}

func (z *sevenReader) open(index int) (io.ReadCloser, error) {
	stream, err := z.File[index].Open()
	if err != nil {
		return nil, err
	}
	return &checkedSeven{stream, z.File[index], crc32.NewIEEE()}, nil
}

func (z *sevenReader) Close() { z.file.Close() }

// checkedSeven: az ellenőrző összeget a könyvtár nem nézi meg.
type checkedSeven struct {
	io.ReadCloser
	file *sevenzip.File
	sum  hash.Hash32
}

func (c *checkedSeven) Read(data []byte) (int, error) {
	count, err := c.ReadCloser.Read(data)
	c.sum.Write(data[:count])
	if err == io.EOF && c.file.CRC32 != 0 && c.sum.Sum32() != c.file.CRC32 {
		return count, fail("wrong checksum")
	}
	return count, err
}

// ------------------------------------------------------------------ tar

type tarReader struct {
	stream func() (io.ReadCloser, error)
	input  io.ReadCloser
	tar    *tar.Reader
	next   int // a következő fejléc sorszáma
	busy   bool
}

func (t *tarReader) Close() {
	if t.input != nil {
		t.input.Close()
		t.input = nil
	}
}

func (t *tarReader) start() error {
	t.Close()
	input, err := t.stream()
	if err != nil {
		return err
	}
	t.input, t.tar, t.next = input, tar.NewReader(input), 0
	return nil
}

func (t *tarReader) entries() ([]archiveEntry, error) {
	if err := t.start(); err != nil {
		return nil, err
	}
	defer t.Close()
	result := []archiveEntry{}
	places := map[string]int{}
	for {
		header, err := t.tar.Next()
		if err == io.EOF {
			return result, nil
		}
		if err != nil && !errors.Is(err, tar.ErrInsecurePath) {
			return nil, err
		}
		entry := archiveEntry{Name: cleanName(header.Name), Size: header.Size, Mode: header.FileInfo().Mode() &^ (os.ModeSetuid | os.ModeSetgid | os.ModeSticky), Time: header.ModTime, Owner: tarOwner(header.Uname, header.Gname, header.Uid, header.Gid)}
		switch header.Typeflag {
		case tar.TypeDir:
			entry.Dir, entry.Size = true, 0
		case tar.TypeSymlink:
			entry.Link = header.Linkname
		case tar.TypeLink:
			target, found := places[cleanName(header.Linkname)]
			if found {
				if deeper := result[target].Target; deeper > 0 {
					target = deeper - 1
				}
				entry.Target, entry.Size, entry.Mode, entry.Link = target+1, result[target].Size, result[target].Mode, result[target].Link
			}
		case tar.TypeXGlobalHeader:
			entry.Skip = true
		}
		if !entry.Skip {
			places[entry.Name] = len(result)
		}
		result = append(result, entry)
	}
}

type tarEntry struct {
	io.Reader
	close func()
}

func (e tarEntry) Close() error {
	e.close()
	return nil
}

func (t *tarReader) open(index int) (io.ReadCloser, error) {
	source := t
	if t.busy { // egyszerre két tétel kell: a másodikhoz külön olvasó
		source = &tarReader{stream: t.stream}
	}
	if source.input == nil || source.next > index {
		if err := source.start(); err != nil {
			return nil, err
		}
	}
	for source.next <= index {
		if _, err := source.tar.Next(); err != nil && !errors.Is(err, tar.ErrInsecurePath) {
			source.Close()
			if err == io.EOF {
				err = io.ErrUnexpectedEOF
			}
			return nil, err
		}
		source.next++
	}
	source.busy = true
	return tarEntry{source.tar, func() {
		source.busy = false
		if source != t {
			source.Close()
		}
	}}, nil
}

// ------------------------------------------------------------------ rar

type rarReader struct {
	host  filesystem
	file  string
	first func() (fileHandle, error) // az első kötet
	input *rardecode.ReadCloser
	next  int
	busy  bool

	password string
}

// rarVolumes: a kötetek az archívum mappájából.
type rarVolumes struct{ r *rarReader }

func (v rarVolumes) Open(name string) (iofs.File, error) {
	if name == v.r.host.base(v.r.file) {
		return v.r.first()
	}
	return v.r.host.OpenFile(v.r.host.join(v.r.host.dir(v.r.file), name), os.O_RDONLY, 0)
}

const rarDictionary = 1 << 30 // ennyi memóriát engedünk a kibontásnak

func (z *rarReader) start() error {
	z.Close()
	options := []rardecode.Option{rardecode.FileSystem(rarVolumes{z}), rardecode.MaxDictionarySize(rarDictionary)}
	if z.password != "" {
		options = append(options, rardecode.Password(z.password))
	}
	input, err := rardecode.OpenReader(z.host.base(z.file), options...)
	if err != nil {
		return err
	}
	z.input, z.next = input, 0
	return nil
}

func (z *rarReader) Close() {
	if z.input != nil {
		z.input.Close()
		z.input = nil
	}
}

func (z *rarReader) entries() ([]archiveEntry, error) {
	if err := z.start(); err != nil {
		return nil, err
	}
	defer z.Close()
	result := []archiveEntry{}
	places := map[string]int{}
	for {
		header, err := z.input.Next()
		if err == io.EOF {
			return result, nil
		}
		if err != nil {
			return nil, err
		}
		entry := archiveEntry{Name: cleanName(header.Name), Dir: header.IsDir, Size: header.UnPackedSize, Mode: header.Mode() &^ os.ModeDir, Time: header.ModificationTime, Locked: header.Encrypted && !header.IsDir}
		if header.HostOS != rardecode.HostOSUnix {
			entry.Mode = plainMode(entry.Dir)
		}
		switch header.LinkType {
		case rardecode.LinkTypeUnixSymlink, rardecode.LinkTypeWindowsSymlink, rardecode.LinkTypeWindowsJunction:
			entry.Link, entry.Mode = strings.ReplaceAll(header.LinkTarget, `\`, "/"), 0o777|os.ModeSymlink
			entry.Dir = false
		case rardecode.LinkTypeHardLink, rardecode.LinkTypeFileCopy:
			if target, found := places[cleanName(header.LinkTarget)]; found {
				entry.Target, entry.Size = target+1, result[target].Size
			}
		default:
			if entry.Mode&os.ModeSymlink != 0 && !header.Encrypted {
				target, _ := io.ReadAll(io.LimitReader(z.input, 4096))
				entry.Link = string(target)
			} else if header.UnKnownSize {
				if entry.Size, err = io.Copy(io.Discard, z.input); err != nil {
					return nil, err
				}
			}
		}
		if entry.Link != "" || entry.Dir {
			entry.Size = 0
		}
		places[entry.Name] = len(result)
		result = append(result, entry)
	}
}

func (z *rarReader) open(index int) (io.ReadCloser, error) {
	source := z
	if z.busy {
		source = &rarReader{host: z.host, file: z.file, first: z.first, password: z.password}
	}
	if source.input == nil || source.next > index {
		if err := source.start(); err != nil {
			return nil, err
		}
	}
	for source.next <= index {
		header, err := source.input.Next()
		if err != nil {
			source.Close()
			if err == io.EOF {
				err = io.ErrUnexpectedEOF
			}
			return nil, err
		}
		source.next++
		if source.next > index && header.Encrypted && z.password == "" {
			return nil, errEncrypted
		}
	}
	source.busy = true
	return tarEntry{source.input, func() {
		source.busy = false
		if source != z {
			source.Close()
		}
	}}, nil
}

// ------------------------------------------------------------------ Egyetlen tömörített fájl (napló.log.gz)

type singleReader struct {
	name   string
	stamp  time.Time
	stream func() (io.ReadCloser, error)
}

func (z *singleReader) entries() ([]archiveEntry, error) {
	stream, err := z.stream()
	if err != nil {
		return nil, err
	}
	defer stream.Close()
	size, err := io.Copy(io.Discard, stream) // a kibontott méret sehol nincs megbízhatóan leírva
	if err != nil {
		return nil, err
	}
	return []archiveEntry{{Name: cleanName(z.name), Size: size, Mode: 0o644, Time: z.stamp}}, nil
}

func (z *singleReader) open(int) (io.ReadCloser, error) { return z.stream() }
func (z *singleReader) Close()                          {}
