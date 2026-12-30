package main

// Egy SFTP-kapcsolat fájljai. A Commander "net:név/útvonal" alakban látja őket.

import (
	"errors"
	"os"
	"path"
	"strings"
	"sync"
	"time"

	"github.com/pkg/sftp"
)

type sftpFiles struct {
	site string
	conn *sftp.Client
	// A kapcsolat elején olvasott nevek a tulajdonosokhoz.
	accounts *sftpAccounts
}

func (f sftpFiles) Lstat(name string) (os.FileInfo, error)     { return f.conn.Lstat(name) }
func (f sftpFiles) Stat(name string) (os.FileInfo, error)      { return f.conn.Stat(name) }
func (f sftpFiles) ReadDir(name string) ([]os.FileInfo, error) { return f.conn.ReadDir(name) }
func (f sftpFiles) MkdirAll(name string) error                 { return f.conn.MkdirAll(name) }
func (f sftpFiles) Remove(name string) error                   { return f.conn.Remove(name) }
func (f sftpFiles) Chmod(name string, mode os.FileMode) error  { return f.conn.Chmod(name, mode) }
func (f sftpFiles) Chtimes(name string, stamp time.Time) error {
	return f.conn.Chtimes(name, stamp, stamp)
}
func (f sftpFiles) Symlink(target, name string) error      { return f.conn.Symlink(target, name) }
func (f sftpFiles) Readlink(name string) (string, error)   { return f.conn.ReadLink(name) }
func (f sftpFiles) Truncate(name string, size int64) error { return f.conn.Truncate(name, size) }
func (f sftpFiles) RealPath(name string) (string, error)   { return f.conn.RealPath(name) }

// follow: a linkek célja; egyszerre többet kérdez, mert minden kérdés egy oda-vissza út a hálózaton.
func (f sftpFiles) follow(dir string, entries []os.FileInfo) []os.FileInfo {
	result := make([]os.FileInfo, len(entries))
	var wait sync.WaitGroup
	slots := make(chan struct{}, 16)
	for i, info := range entries {
		result[i] = info
		if info.Mode()&os.ModeSymlink == 0 {
			continue
		}
		wait.Add(1)
		slots <- struct{}{}
		go func() {
			defer wait.Done()
			if target, err := f.conn.Stat(path.Join(dir, info.Name())); err == nil {
				result[i] = target
			}
			<-slots
		}()
	}
	wait.Wait()
	return result
}

// OpenFile: hozzáfűzésnél magunk állunk a végére, mert az egyszerre küldött darabok sorrendje a kiszolgálón nem biztos.
func (f sftpFiles) OpenFile(name string, flags int, perm os.FileMode) (fileHandle, error) {
	appending := flags&os.O_APPEND != 0
	created := false
	if flags&os.O_CREATE != 0 {
		_, err := f.conn.Lstat(name)
		created = errors.Is(err, os.ErrNotExist)
	}
	file, err := f.conn.OpenFile(name, flags&^os.O_APPEND)
	if err != nil {
		return nil, err
	}
	if created {
		_ = file.Chmod(perm)
	}
	if appending {
		if _, err := file.Seek(0, 2); err != nil {
			file.Close()
			return nil, err
		}
	}
	return file, nil
}

func (f sftpFiles) Mkdir(name string, perm os.FileMode) error {
	if err := f.conn.Mkdir(name); err != nil {
		return err
	}
	_ = f.conn.Chmod(name, perm)
	return nil
}

func (f sftpFiles) Rename(from, to string) error {
	if _, found := f.conn.HasExtension("posix-rename@openssh.com"); found {
		return f.conn.PosixRename(from, to)
	}
	err := f.conn.Rename(from, to)
	if err == nil {
		return nil
	}
	// Az alap SFTP-átnevezés meglévő célra nem megy: a régit félretesszük, és csak siker után töröljük.
	if info, statError := f.conn.Lstat(to); statError != nil || info.IsDir() {
		return err
	}
	aside := path.Join(path.Dir(to), ".commander-"+randomHex(6))
	if f.conn.Rename(to, aside) != nil {
		return err
	}
	if err := f.conn.Rename(from, to); err != nil {
		_ = f.conn.Rename(aside, to)
		return err
	}
	return f.conn.Remove(aside)
}

func (f sftpFiles) join(parts ...string) string { return path.Join(parts...) }
func (f sftpFiles) dir(name string) string      { return path.Dir(name) }
func (f sftpFiles) base(name string) string     { return path.Base(name) }
func (f sftpFiles) clean(name string) string    { return path.Clean(name) }
func (f sftpFiles) client(name string) string   { return networkPrefix + f.site + name }
func (f sftpFiles) samePath(a, b string) bool   { return path.Clean(a) == path.Clean(b) }

func (f sftpFiles) validName(name string) bool {
	return name != "" && name != "." && name != ".." && !strings.ContainsAny(name, "/\x00")
}

func (f sftpFiles) hasPathPrefix(name, folder string) bool {
	return strings.HasPrefix(path.Clean(name)+"/", strings.TrimRight(path.Clean(folder), "/")+"/") && !f.samePath(name, folder)
}

func (f sftpFiles) statVFS(name string) *sftp.StatVFS {
	if _, found := f.conn.HasExtension("statvfs@openssh.com"); !found {
		return nil
	}
	stat, err := f.conn.StatVFS(name)
	if err != nil {
		return nil
	}
	return stat
}

func (f sftpFiles) siteName() string { return f.site }
func (f sftpFiles) protocol() string { return "SFTP" }

func (f sftpFiles) space(name string) (total, free uint64) {
	if stat := f.statVFS(name); stat != nil {
		return stat.TotalSpace(), stat.Bavail * stat.Frsize
	}
	return 0, 0
}

// sameDevice: ha a kiszolgáló nem árulja el, igen; az átnevezés hibájából úgyis kiderül (crossDevice).
func (f sftpFiles) sameDevice(from, toDir string) bool {
	a, b := f.statVFS(from), f.statVFS(toDir)
	return a == nil || b == nil || a.Fsid == b.Fsid
}

// crossDevice: az SFTP erre csak általános hibát ad.
func (f sftpFiles) crossDevice(err error) bool {
	var status *sftp.StatusError
	return errors.As(err, &status) && status.FxCode() == sftp.ErrSSHFxFailure
}

func (f sftpFiles) hardLinkKey(os.FileInfo) (string, bool) { return "", false }

func (f sftpFiles) keepOwner(name string, info os.FileInfo) {
	if info == nil {
		return
	}
	if stat, ok := info.Sys().(*sftp.FileStat); ok {
		_ = f.conn.Chown(name, int(stat.UID), int(stat.GID))
	}
}

// pseudo: ezekbe a keresés nem megy bele: nem valódi fájlok, némelyik olvasása örökre várna.
func (f sftpFiles) pseudo(name string) bool {
	return name == "/proc" || name == "/sys" || name == "/dev"
}
