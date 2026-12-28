package main

// Egy Android-telefon fájljai. A listák és az adatok az adb sync szolgáltatásából jönnek, a többi a telefon parancsaival megy: a sync
// csak egész fájlokat tud átadni, a nézőnek és a folytatott másolásnak viszont a közepükből kell.

import (
	"errors"
	"io"
	"os"
	"path"
	"strconv"
	"strings"
	"time"
)

const (
	adbBlock = 64 << 10
	adbSkip  = 1 << 20 // ennyit inkább átolvasunk, mint hogy új parancsot indítsunk
)

type adbFiles struct {
	phone *adbPhone
	name  string
}

// sequential: a már létező végét csak folytatni tudja, a közepébe írni nem (upload).
type sequential interface{ sequential() }

func (*ftpFile) sequential() {}
func (*adbFile) sequential() {}

func (f adbFiles) stat(name string, follow bool) (adbInfo, error) {
	answers, err := f.phone.stats([]string{name}, follow)
	if err != nil {
		return adbInfo{}, err
	}
	return answers[0].info, answers[0].err
}

func (f adbFiles) Lstat(name string) (os.FileInfo, error)     { return known(f.stat(name, false)) }
func (f adbFiles) Stat(name string) (os.FileInfo, error)      { return known(f.stat(name, true)) }
func (f adbFiles) ReadDir(name string) ([]os.FileInfo, error) { return f.phone.list(name) }

// known: hibánál az interfész is nil legyen.
func known(info adbInfo, err error) (os.FileInfo, error) {
	if err != nil {
		return nil, err
	}
	return info, nil
}

func (f adbFiles) follow(dir string, entries []os.FileInfo) []os.FileInfo {
	result := append([]os.FileInfo{}, entries...)
	names, places := []string{}, []int{}
	for i, info := range entries {
		if info.Mode()&os.ModeSymlink != 0 {
			names, places = append(names, path.Join(dir, info.Name())), append(places, i)
		}
	}
	if len(names) == 0 {
		return result
	}
	if answers, err := f.phone.stats(names, true); err == nil {
		for i, answer := range answers {
			if answer.err == nil {
				result[places[i]] = answer.info
			}
		}
	}
	return result
}

// do: egy parancs, amelynek csak a sikere érdekes; a nevek a végére kerülnek.
func (f adbFiles) do(command string, names ...string) error {
	for _, name := range names {
		command += " " + quoted(name)
	}
	_, err := f.phone.run(command)
	return err
}

func (f adbFiles) line(command, name string) (string, error) {
	output, err := f.phone.run(command + " " + quoted(name))
	return strings.TrimSuffix(output, "\n"), err
}

func (f adbFiles) Mkdir(name string, perm os.FileMode) error {
	if err := f.do("mkdir", name); err != nil {
		return err
	}
	_ = f.Chmod(name, perm)
	return nil
}

func (f adbFiles) MkdirAll(name string) error {
	if info, err := f.stat(name, true); err == nil && info.IsDir() {
		return nil
	}
	return f.do("mkdir -p", name)
}

func (f adbFiles) Remove(name string) error {
	info, err := f.stat(name, false)
	if err != nil {
		return err
	}
	if info.IsDir() {
		return f.do("rmdir", name)
	}
	return f.do("rm -f", name)
}

// Rename: az mv egy meglévő mappába beletenné. A közös tárhelyen a kis- és nagybetű egyforma, ott az mv azt mondaná, hogy a kettő ugyanaz.
func (f adbFiles) Rename(from, to string) error {
	if info, err := f.stat(to, false); err == nil && info.IsDir() && !f.samePath(from, to) {
		return os.ErrExist
	}
	if from == to || !f.samePath(from, to) {
		return f.do("mv -f", from, to)
	}
	aside := path.Join(path.Dir(to), ".commander-"+randomHex(6))
	if err := f.do("mv -f", from, aside); err != nil {
		return err
	}
	if err := f.do("mv -f", aside, to); err != nil {
		_ = f.do("mv -f", aside, from)
		return err
	}
	return nil
}

func (f adbFiles) Chmod(name string, mode os.FileMode) error {
	return f.do("chmod "+strconv.FormatUint(uint64(mode.Perm()), 8), name)
}

func (f adbFiles) Chtimes(name string, stamp time.Time) error {
	return f.do("TZ=UTC0 touch -c -m -t "+stamp.UTC().Format("200601021504.05"), name)
}

func (f adbFiles) Symlink(target, name string) error {
	if strings.HasPrefix(target, "-") {
		target = "./" + target
	}
	return f.do("ln -s", target, name)
}

func (f adbFiles) Readlink(name string) (string, error) { return f.line("readlink", name) }

func (f adbFiles) Truncate(name string, size int64) error {
	return f.do("truncate -s "+strconv.FormatInt(size, 10), name)
}

func (f adbFiles) RealPath(name string) (string, error) {
	if name == "." {
		return phoneHome, nil
	}
	if _, err := f.stat(name, true); err != nil { // a realpath a hiányzó nevet is elfogadhatja
		return "", err
	}
	return f.line("realpath", name)
}

// ------------------------------------------------------------------ Fájlok tartalma

// adbFile: egy nyitott fájl. Az olvasás ott indít parancsot, ahonnan kérik; az írás csak sorban mehet.
type adbFile struct {
	files   adbFiles
	name    string
	writing bool
	pos     int64
	failed  error
	shell   *adbShell
	written chan error // írásnál a parancs vége
}

func (f adbFiles) OpenFile(name string, flags int, _ os.FileMode) (fileHandle, error) {
	file := &adbFile{files: f, name: name, writing: flags&(os.O_WRONLY|os.O_RDWR) != 0}
	var err error
	switch {
	case !file.writing:
	case flags&os.O_APPEND != 0:
		err = file.startWriting(true)
	case flags&(os.O_EXCL|os.O_TRUNC) != 0:
		err = file.startWriting(false)
	case flags&os.O_CREATE == 0: // csak azt nézik, írható-e
		if _, err = f.stat(name, true); err == nil {
			if err = f.do("test -w", name); errors.Is(err, errRefusedByPhone) {
				err = os.ErrPermission
			}
		}
	}
	if err != nil {
		return nil, err
	}
	return file, nil
}

func (h *adbFile) startReading() error {
	command, skip := "exec cat "+quoted(h.name), h.pos
	if blocks := h.pos / adbBlock; blocks > 0 {
		command = "exec dd bs=" + strconv.Itoa(adbBlock) + " skip=" + strconv.FormatInt(blocks, 10) + " if=" + quoted(h.name)
		skip = h.pos % adbBlock
	}
	shell, err := h.files.phone.shell(command)
	if err != nil {
		return err
	}
	if _, err := io.CopyN(io.Discard, shell, skip); err != nil {
		shell.conn.Close()
		return err // io.EOF: a fájl vége után kérték
	}
	h.shell = shell
	return nil
}

// startWriting: a telefon az "ok"-kal jelzi, hogy meg tudta nyitni.
func (h *adbFile) startWriting(appending bool) error {
	open := map[bool]string{true: ">>", false: ">"}[appending]
	shell, err := h.files.phone.shell("exec 3" + open + quoted(h.name) + " && echo ok && exec cat >&3")
	if err != nil {
		return err
	}
	answer := make([]byte, 3)
	if _, err := io.ReadFull(shell, answer); err != nil {
		shell.conn.Close()
		if errors.Is(err, io.EOF) || errors.Is(err, io.ErrUnexpectedEOF) {
			err = errRefusedByPhone
		}
		return err
	}
	h.shell, h.written = shell, make(chan error, 1)
	go func() {
		_, err := io.Copy(io.Discard, shell)
		h.written <- err
	}()
	return nil
}

// stop: a folyó átvitel vége; írásnál megvárja, hogy a telefon mindent kiírt-e.
func (h *adbFile) stop() error {
	if h.shell == nil {
		return nil
	}
	shell := h.shell
	h.shell = nil
	defer shell.conn.Close()
	if !h.writing {
		return nil
	}
	err := shell.packet(shellCloseIn, nil)
	select {
	case reason := <-h.written:
		return reason
	case <-time.After(adbFinishTime):
		return errors.Join(errPhoneLost, err)
	}
}

func (h *adbFile) Read(into []byte) (int, error) {
	if h.failed != nil {
		return 0, h.failed
	}
	if len(into) == 0 {
		return 0, nil
	}
	if h.shell == nil {
		if h.failed = h.startReading(); h.failed != nil {
			return 0, h.failed
		}
	}
	count, err := h.shell.Read(into)
	h.pos += int64(count)
	if err != nil {
		_ = h.stop()
		h.failed = err
	}
	return count, err
}

func (h *adbFile) ReadAt(into []byte, offset int64) (int, error) {
	if _, err := h.Seek(offset, io.SeekStart); err != nil {
		return 0, err
	}
	count, err := io.ReadFull(h, into)
	if err == io.ErrUnexpectedEOF {
		err = io.EOF
	}
	return count, err
}

func (h *adbFile) Seek(offset int64, whence int) (int64, error) {
	switch whence {
	case io.SeekCurrent:
		offset += h.pos
	case io.SeekEnd:
		info, err := h.files.stat(h.name, true)
		if err != nil && !(h.writing && errors.Is(err, os.ErrNotExist)) { // még nincs meg: az írás hozza létre
			return h.pos, err
		}
		offset += info.size
	}
	if offset < 0 {
		return h.pos, os.ErrInvalid
	}
	if offset == h.pos {
		return h.pos, nil
	}
	if h.writing && h.shell != nil {
		return h.pos, fail("The phone doesn't support this operation")
	}
	if ahead := offset - h.pos; h.shell != nil && h.failed == nil && ahead > 0 && ahead <= adbSkip {
		if _, err := io.CopyN(io.Discard, h, ahead); err == nil {
			return h.pos, nil
		}
	}
	_ = h.stop()
	h.pos, h.failed = offset, nil
	return h.pos, nil
}

// Write: a már elkezdett fájl a végétől folytatódik; a hívó előbb a végére állt.
func (h *adbFile) Write(from []byte) (int, error) {
	if h.failed != nil {
		return 0, h.failed
	}
	if h.shell == nil {
		if h.failed = h.startWriting(h.pos > 0); h.failed != nil {
			return 0, h.failed
		}
	}
	done := 0
	for done < len(from) {
		part := from[done:min(len(from), done+adbPacket)]
		if err := h.shell.packet(shellIn, part); err != nil {
			select { // a megszakadás oka (pl. betelt a tárhely) a parancs végén jön meg
			case reason := <-h.written:
				if reason != nil {
					err = reason
				}
			case <-time.After(5 * time.Second):
			}
			h.shell.conn.Close()
			h.shell, h.failed = nil, err
			return done, err
		}
		done += len(part)
		h.pos += int64(len(part))
	}
	return done, nil
}

// Stat: írásnál előbb befejezi az átvitelt, hogy a méret igaz legyen.
func (h *adbFile) Stat() (os.FileInfo, error) {
	if h.writing {
		if err := h.stop(); err != nil {
			h.failed = err
			return nil, err
		}
	}
	return h.files.Stat(h.name)
}

func (h *adbFile) Close() error { return h.stop() }

// ------------------------------------------------------------------ A többi

func (f adbFiles) join(parts ...string) string { return path.Join(parts...) }
func (f adbFiles) dir(name string) string      { return path.Dir(name) }
func (f adbFiles) base(name string) string     { return path.Base(name) }
func (f adbFiles) clean(name string) string    { return path.Clean(name) }
func (f adbFiles) client(name string) string   { return networkPrefix + f.name + name }

// foldsCase: a közös tárhelyen (és a memóriakártyán) a kis- és nagybetű egyforma.
func foldsCase(name string) bool {
	return strings.HasPrefix(name, "/storage/") || strings.HasPrefix(name, phoneHome+"/") || strings.HasPrefix(name, "/mnt/sdcard/")
}

func (f adbFiles) samePath(a, b string) bool {
	a, b = path.Clean(a), path.Clean(b)
	return a == b || foldsCase(a) && foldsCase(b) && strings.EqualFold(a, b)
}

func (f adbFiles) validName(name string) bool {
	return name != "" && name != "." && name != ".." && !strings.ContainsAny(name, "/\x00")
}

func (f adbFiles) hasPathPrefix(name, folder string) bool {
	name, folder = path.Clean(name)+"/", strings.TrimRight(path.Clean(folder), "/")+"/"
	if foldsCase(name) && foldsCase(folder) {
		name, folder = strings.ToLower(name), strings.ToLower(folder)
	}
	return strings.HasPrefix(name, folder) && name != folder
}

func (f adbFiles) sameDevice(from, toDir string) bool {
	a, errA := f.stat(from, false)
	b, errB := f.stat(toDir, true)
	return errA != nil || errB != nil || a.device == b.device
}

func (f adbFiles) crossDevice(error) bool                 { return false } // a sameDevice biztosan tudja
func (f adbFiles) hardLinkKey(os.FileInfo) (string, bool) { return "", false }
func (f adbFiles) keepOwner(string, os.FileInfo)          {}

func (f adbFiles) pseudo(name string) bool {
	switch name {
	case "/proc", "/sys", "/dev", "/acct", "/config", "/d":
		return true
	}
	return false
}

func (f adbFiles) siteName() string                       { return f.name }
func (f adbFiles) protocol() string                       { return "ADB" }
func (f adbFiles) space(name string) (total, free uint64) { return f.phone.space(name) }

func (p *adbPhone) space(name string) (total, free uint64) {
	output, err := p.run("stat -f -c '%S %b %a' " + quoted(name))
	fields := strings.Fields(output)
	if err != nil || len(fields) != 3 {
		return 0, 0
	}
	var numbers [3]uint64
	for i, field := range fields {
		numbers[i], _ = strconv.ParseUint(field, 10, 64)
	}
	return numbers[0] * numbers[1], numbers[0] * numbers[2]
}
