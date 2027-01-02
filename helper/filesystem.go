package main

// A fájlműveletek közös rétege: ugyanaz a kód dolgozik a gép fájljain (localFiles) és egy
// hálózati kapcsolaton (sftpFiles, ftpFiles). Az útvonalak itt már a fájlrendszer saját alakjában vannak.

import (
	"errors"
	"io"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"time"
)

type fileHandle interface {
	io.Reader
	io.ReaderAt
	io.Writer
	io.Seeker
	io.Closer
	Stat() (os.FileInfo, error)
}

type filesystem interface {
	Lstat(path string) (os.FileInfo, error)
	Stat(path string) (os.FileInfo, error)
	ReadDir(path string) ([]os.FileInfo, error)             // a linkek a saját adataikkal
	follow(dir string, entries []os.FileInfo) []os.FileInfo // a linkek a céljuk adataival, ha van
	OpenFile(path string, flags int, perm os.FileMode) (fileHandle, error)
	Mkdir(path string, perm os.FileMode) error
	MkdirAll(path string) error
	Remove(path string) error
	Rename(from, to string) error // a meglévő célfájlt lecseréli
	Chmod(path string, mode os.FileMode) error
	Chtimes(path string, stamp time.Time) error
	Symlink(target, path string) error
	Readlink(path string) (string, error)
	Truncate(path string, size int64) error
	RealPath(path string) (string, error)

	join(parts ...string) string
	dir(path string) string
	base(path string) string
	clean(path string) string
	client(path string) string // a Commander útvonala
	validName(name string) bool
	samePath(a, b string) bool
	hasPathPrefix(path, folder string) bool

	sameDevice(from, toDir string) bool
	hardLinkKey(info os.FileInfo) (string, bool)
	keepOwner(path string, info os.FileInfo)
	pseudo(path string) bool
	crossDevice(err error) bool // az átnevezés azért nem ment-e, mert a cél másik köteten van
}

// remoteFiles: egy hálózati kapcsolat fájljai.
type remoteFiles interface {
	filesystem
	siteName() string
	protocol() string
	space(path string) (total, free uint64) // nulla, ha a kiszolgáló nem árulja el
}

// resolve: a Commander útvonala: melyik fájlrendszer, és azon hol. Windowson a "pc:/" gyökér alakja "".
func resolve(path string) (filesystem, string, error) {
	if strings.HasPrefix(path, networkPrefix) && elevated == "" {
		return resolveNetwork(path)
	}
	result, err := native(path)
	return localFiles{}, result, err
}

// mustResolve: mint a resolve, de a meghajtók listája (Windowson a "pc:/") nem fájl és nem mappa.
func mustResolve(path string) (filesystem, string, error) {
	if strings.HasPrefix(path, networkPrefix) && elevated == "" {
		return resolveNetwork(path)
	}
	result, err := mustNative(path)
	return localFiles{}, result, err
}

// bareInfo: egy mappatétel, amelynek csak a nevét és a fajtáját tudjuk (az adatait nem olvashatjuk).
type bareInfo struct{ entry os.DirEntry }

func (b bareInfo) Name() string       { return b.entry.Name() }
func (b bareInfo) Size() int64        { return 0 }
func (b bareInfo) Mode() os.FileMode  { return b.entry.Type() }
func (b bareInfo) ModTime() time.Time { return time.Unix(0, 0) }
func (b bareInfo) IsDir() bool        { return b.entry.IsDir() }
func (b bareInfo) Sys() any           { return nil }

// localFiles: ennek a gépnek a fájljai.
type localFiles struct{}

func (localFiles) Lstat(path string) (os.FileInfo, error) { return os.Lstat(path) }
func (localFiles) Stat(path string) (os.FileInfo, error)  { return os.Stat(path) }

func (localFiles) ReadDir(path string) ([]os.FileInfo, error) {
	entries, err := os.ReadDir(path)
	if err != nil {
		return nil, err
	}
	result := make([]os.FileInfo, len(entries))
	for i, entry := range entries {
		if info, err := os.Lstat(filepath.Join(path, entry.Name())); err == nil {
			result[i] = info
		} else {
			result[i] = bareInfo{entry}
		}
	}
	return result, nil
}

// follow: Windowson nem csak a szimbolikus link vezethet máshová, ezért minden nem egyszerű tételt megnéz.
func (localFiles) follow(dir string, entries []os.FileInfo) []os.FileInfo {
	result := make([]os.FileInfo, len(entries))
	for i, info := range entries {
		result[i] = info
		if !info.IsDir() && !info.Mode().IsRegular() {
			if target, err := os.Stat(filepath.Join(dir, info.Name())); err == nil {
				result[i] = target
			}
		}
	}
	return result
}

func (localFiles) OpenFile(path string, flags int, perm os.FileMode) (fileHandle, error) {
	fresh := false
	if elevated != "" && flags&os.O_CREATE != 0 {
		_, err := os.Lstat(path)
		fresh = errors.Is(err, os.ErrNotExist)
	}
	file, err := os.OpenFile(path, flags, perm)
	if err != nil {
		return nil, err // nem a nil *os.File, mert az interfészben nem lenne nil
	}
	if fresh {
		giveFile(file)
	}
	return file, nil
}

func (localFiles) Mkdir(path string, perm os.FileMode) error {
	err := os.Mkdir(path, perm)
	if err == nil && elevated != "" {
		giveDirectory(path)
	}
	return err
}

func (localFiles) MkdirAll(path string) error {
	missing := []string{}
	for folder := path; elevated != ""; folder = filepath.Dir(folder) {
		if _, err := os.Lstat(folder); !errors.Is(err, os.ErrNotExist) || folder == filepath.Dir(folder) {
			break
		}
		missing = append(missing, folder)
	}
	err := os.MkdirAll(path, 0o777)
	for _, folder := range slices.Backward(missing) {
		giveDirectory(folder)
	}
	return err
}

func (localFiles) Remove(path string) error                   { return os.Remove(path) }
func (localFiles) Rename(from, to string) error               { return os.Rename(from, to) }
func (localFiles) Chmod(path string, mode os.FileMode) error  { return os.Chmod(path, mode) }
func (localFiles) Chtimes(path string, stamp time.Time) error { return os.Chtimes(path, stamp, stamp) }
func (localFiles) Symlink(target, path string) error          { return os.Symlink(target, path) }
func (localFiles) Readlink(path string) (string, error)       { return os.Readlink(path) }
func (localFiles) Truncate(path string, size int64) error     { return os.Truncate(path, size) }
func (localFiles) RealPath(path string) (string, error)       { return filepath.EvalSymlinks(path) }

func (localFiles) join(parts ...string) string            { return filepath.Join(parts...) }
func (localFiles) dir(path string) string                 { return filepath.Dir(path) }
func (localFiles) base(path string) string                { return filepath.Base(path) }
func (localFiles) clean(path string) string               { return filepath.Clean(path) }
func (localFiles) client(path string) string              { return toClient(path) }
func (localFiles) validName(name string) bool             { return validName(name) }
func (localFiles) samePath(a, b string) bool              { return samePath(a, b) }
func (localFiles) hasPathPrefix(path, folder string) bool { return hasPathPrefix(path, folder) }

func (localFiles) sameDevice(from, toDir string) bool          { return sameDevice(from, toDir) }
func (localFiles) hardLinkKey(info os.FileInfo) (string, bool) { return hardLinkKey(info) }
func (localFiles) keepOwner(path string, info os.FileInfo)     { keepOwner(path, info) }
func (localFiles) pseudo(path string) bool                     { return pseudoFilesystem(path) }
func (localFiles) crossDevice(error) bool                      { return false } // a sameDevice biztosan tudja
