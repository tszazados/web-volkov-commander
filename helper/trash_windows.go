package main

// A Windows Lomtára: minden meghajtón a $Recycle.Bin\<a felhasználó azonosítója> mappa. Egy tétel két fájl: a $Rxxxxxx a tartalom,
// a $Ixxxxxx a leírója (változat, méret, a törlés ideje, a régi hely). Az Intéző is ezekből olvassa ki, mi van benne.

import (
	"bytes"
	"encoding/binary"
	"os"
	"path/filepath"
	"strings"
	"syscall"
	"time"
	"unicode/utf16"
	"unsafe"
)

const (
	driveFixed     = 3
	recycleBin     = `$Recycle.Bin`
	recycleVersion = 2 // a Windows 10 óta; az 1-esben a régi hely kötött hosszú volt
	recycleHeader  = 28
	folderSizeTime = 2 * time.Second // egy nagy mappát nem mérünk végig, a mérete csak tájékoztató
	binMarker      = "[.ShellClassInfo]\r\nCLSID={645FF040-5081-101B-9F08-00AA002F954E}\r\nLocalizedResourceName=@%SystemRoot%\\system32\\shell32.dll,-8964\r\n"
)

var updateRecycleBinIcon = syscall.NewLazyDLL("shell32.dll").NewProc("SHUpdateRecycleBinIcon")

func fixedDrive(root string) bool {
	pointer, err := syscall.UTF16PtrFromString(root)
	if err != nil {
		return false
	}
	kind, _, _ := getDriveType.Call(uintptr(unsafe.Pointer(pointer)))
	return kind == driveFixed
}

func userSID() (string, error) {
	token, err := syscall.OpenCurrentProcessToken()
	if err != nil {
		return "", err
	}
	defer token.Close()
	user, err := token.GetTokenUser()
	if err != nil {
		return "", err
	}
	return user.User.Sid.String()
}

func hide(path string) {
	if pointer, err := syscall.UTF16PtrFromString(path); err == nil {
		_ = syscall.SetFileAttributes(pointer, syscall.FILE_ATTRIBUTE_HIDDEN|syscall.FILE_ATTRIBUTE_SYSTEM)
	}
}

// ownBin: a felhasználó Lomtára a meghajtón; ha még nem törölt róla semmit, elkészíti.
func ownBin(root string) (string, error) {
	missing := noTrash{"There is no Recycle Bin on this drive"}
	sid, err := userSID()
	if err != nil || !fixedDrive(root) || !isDirectory(localFiles{}, root+recycleBin) {
		return "", missing
	}
	folder := filepath.Join(root, recycleBin, sid)
	if isDirectory(localFiles{}, folder) {
		return folder, nil
	}
	if os.Mkdir(folder, 0o700) != nil {
		return "", missing
	}
	marker := filepath.Join(folder, "desktop.ini")
	_ = os.WriteFile(marker, []byte(binMarker), 0o600)
	hide(marker)
	hide(folder)
	return folder, nil
}

func moveToTrash(path string) error {
	root := volume(path) + `\`
	if insideFolder(path, root+recycleBin) {
		return noTrash{"It is already in the Recycle Bin"}
	}
	if samePath(path, root) {
		return noTrash{"A whole drive can't go to the Recycle Bin"}
	}
	folder, err := ownBin(root)
	if err != nil {
		return err
	}
	info, err := os.Lstat(path)
	if err != nil {
		return err
	}
	name := strings.ToUpper(randomHex(3)) + shortName(filepath.Ext(path), 60)
	item := trashed{file: filepath.Join(folder, "$R"+name), info: filepath.Join(folder, "$I"+name), path: path, size: info.Size(), time: time.Now()}
	if info.IsDir() {
		item.size = folderSize(path)
	}
	file, err := os.OpenFile(item.info, os.O_CREATE|os.O_EXCL|os.O_WRONLY, 0o600)
	if err != nil {
		return err
	}
	_, err = file.Write(recycleInfo(item))
	if closing := file.Close(); err == nil {
		err = closing
	}
	if err == nil {
		err = os.Rename(path, item.file)
	}
	if err != nil {
		_ = os.Remove(item.info)
		return err
	}
	if updateRecycleBinIcon.Find() == nil {
		_, _, _ = updateRecycleBinIcon.Call()
	}
	return nil
}

func folderSize(path string) int64 {
	total, end := int64(0), time.Now().Add(folderSizeTime)
	_ = filepath.WalkDir(path, func(_ string, entry os.DirEntry, err error) error {
		if time.Now().After(end) {
			return filepath.SkipAll
		}
		if err == nil && entry.Type().IsRegular() {
			if info, err := entry.Info(); err == nil {
				total += info.Size()
			}
		}
		return nil
	})
	return total
}

// recycleInfo: a $I fájl tartalma.
func recycleInfo(item trashed) []byte {
	name := append(utf16.Encode([]rune(item.path)), 0)
	stamp := syscall.NsecToFiletime(item.time.UnixNano())
	data := &bytes.Buffer{}
	for _, value := range []any{int64(recycleVersion), item.size, stamp.LowDateTime, stamp.HighDateTime, uint32(len(name)), name} {
		_ = binary.Write(data, binary.LittleEndian, value)
	}
	return data.Bytes()
}

func parseRecycleInfo(data []byte) (path string, size int64, stamp time.Time, ok bool) {
	if len(data) < recycleHeader {
		return "", 0, time.Time{}, false
	}
	name := data[recycleHeader:]
	switch binary.LittleEndian.Uint64(data) {
	case 1:
		name = data[recycleHeader-4:]
	case recycleVersion:
		if length := 2 * int(binary.LittleEndian.Uint32(data[recycleHeader-4:])); length >= 0 && length < len(name) {
			name = name[:length]
		}
	default:
		return "", 0, time.Time{}, false
	}
	units := make([]uint16, len(name)/2)
	for i := range units {
		units[i] = binary.LittleEndian.Uint16(name[2*i:])
	}
	path = filepath.Clean(syscall.UTF16ToString(units))
	filetime := syscall.Filetime{LowDateTime: binary.LittleEndian.Uint32(data[16:]), HighDateTime: binary.LittleEndian.Uint32(data[20:])}
	return path, int64(binary.LittleEndian.Uint64(data[8:])), time.Unix(0, filetime.Nanoseconds()), len(volume(path)) == 2 && filepath.IsAbs(path)
}

func listTrash() []trashed {
	result := []trashed{}
	sid, err := userSID()
	if err != nil {
		return result
	}
	mask, _, _ := getLogicalDrives.Call()
	for i := 0; i < 26; i++ {
		root := string(rune('A'+i)) + `:\`
		if mask&(1<<i) == 0 || !fixedDrive(root) {
			continue
		}
		folder := filepath.Join(root, recycleBin, sid)
		entries, _ := os.ReadDir(folder)
		for _, entry := range entries {
			name, isInfo := strings.CutPrefix(entry.Name(), "$I")
			if !isInfo {
				continue
			}
			item := trashed{file: filepath.Join(folder, "$R"+name), info: filepath.Join(folder, entry.Name())}
			stat, err := os.Lstat(item.file)
			if err != nil {
				continue // egyedül maradt leíró: a tartalmát már törölték
			}
			data, err := os.ReadFile(item.info)
			if err != nil {
				continue
			}
			ok := false
			if item.path, item.size, item.time, ok = parseRecycleInfo(data); !ok {
				continue
			}
			item.dir = stat.IsDir()
			result = append(result, item)
		}
	}
	return result
}
