package main

import (
	"errors"
	"path/filepath"
	"regexp"
	"runtime"
	"strings"
	"syscall"
	"unsafe"

	"golang.org/x/sys/windows"
)

var (
	setVolumeLabel = kernel32.NewProc("SetVolumeLabelW")
	shellExecuteEx = shell32.NewProc("ShellExecuteExW")
	driveInPath    = regexp.MustCompile(`^pc:/([A-Za-z]:)(/|$)`)
)

const labelToolWait = 60 * 1000 // ezredmásodperc

func labelledDrive(path string) (string, error) {
	found := driveInPath.FindStringSubmatch(path)
	if found == nil {
		return "", fail("Only a drive with a letter has a label")
	}
	return strings.ToUpper(found[1]), nil
}

func readLabel(drive string) (volumeLabel, error) {
	root, err := windows.UTF16PtrFromString(drive + `\`)
	if err != nil {
		return volumeLabel{}, err
	}
	if kind, _, _ := getDriveType.Call(uintptr(unsafe.Pointer(root))); kind == driveRemote {
		return volumeLabel{}, fail("The label of a network drive can be changed only on its own computer")
	}
	label, filesystem := volumeInfo(drive + `\`)
	if filesystem == "" {
		return volumeLabel{}, fail("The drive is not ready")
	}
	most := 32
	if strings.Contains(strings.ToUpper(filesystem), "FAT") {
		most = 11
	}
	return volumeLabel{Drive: drive, Label: label, Most: most}, nil
}

func changeLabel(old volumeLabel, label string, admin bool) (volumeLabel, error) {
	root, err := windows.UTF16PtrFromString(old.Drive + `\`)
	if err != nil {
		return volumeLabel{}, err
	}
	var wanted *uint16 // a nil törli a címkét
	if label != "" {
		if wanted, err = windows.UTF16PtrFromString(label); err != nil {
			return volumeLabel{}, err
		}
	}
	result, _, err := setVolumeLabel.Call(uintptr(unsafe.Pointer(root)), uintptr(unsafe.Pointer(wanted)))
	switch {
	case result != 0:
		return readLabel(old.Drive)
	case errors.Is(err, windows.ERROR_ACCESS_DENIED) && admin:
		return labelAsAdministrator(old.Drive, label)
	case errors.Is(err, windows.ERROR_ACCESS_DENIED):
		old.Needs = "admin"
		return old, nil
	case errors.Is(err, windows.ERROR_WRITE_PROTECT):
		return volumeLabel{}, fail("The drive is write-protected")
	case errors.Is(err, windows.ERROR_INVALID_NAME), errors.Is(err, windows.ERROR_LABEL_TOO_LONG):
		return volumeLabel{}, fail("This label can't be used on this drive")
	}
	return volumeLabel{}, err
}

// Az x/sys/windows-ban csak a ShellExecuteW van meg, az pedig nem adja vissza az elindított programot.
type shellExecuteInfo struct {
	size       uint32
	mask       uint32
	window     uintptr
	verb       *uint16
	file       *uint16
	parameters *uint16
	folder     *uint16
	show       int32
	instance   uintptr
	idList     uintptr
	class      *uint16
	classKey   uintptr
	hotKey     uint32
	icon       uintptr
	process    windows.Handle
}

// labelAsAdministrator: a Windows saját label.exe programjával, rendszergazdaként. Az engedélyt a Windows kéri meg a felhasználótól;
// a segédprogram maga sosem kap több jogot. Hogy sikerült-e, azt a címke mutatja meg.
func labelAsAdministrator(drive, label string) (volumeLabel, error) {
	if label == "" { // törléskor a label.exe egy ablakban kérdezne
		return volumeLabel{}, fail("Only an administrator can remove the label of this drive. It can be changed to another one")
	}
	if strings.ContainsAny(label, `/"`) { // a label.exe kapcsolónak vagy idézőjelnek venné
		return volumeLabel{}, fail(`The label of this drive can't have / or " in it`)
	}
	verb, _ := windows.UTF16PtrFromString("runas")
	file, err := windows.UTF16PtrFromString(filepath.Join(systemFolder(), "label.exe"))
	if err != nil {
		return volumeLabel{}, err
	}
	parameters, err := windows.UTF16PtrFromString(drive + " " + label)
	if err != nil {
		return volumeLabel{}, err
	}
	const keepProcess, waitForStart, noErrorWindow = 0x40, 0x100, 0x400
	info := shellExecuteInfo{mask: keepProcess | waitForStart | noErrorWindow, verb: verb, file: file, parameters: parameters, show: windows.SW_HIDE}
	info.size = uint32(unsafe.Sizeof(info))
	done := make(chan error)
	go func() { // mint az openFileWithProgram-ban
		runtime.LockOSThread()
		defer runtime.UnlockOSThread()
		if err := windows.CoInitializeEx(0, windows.COINIT_APARTMENTTHREADED|windows.COINIT_DISABLE_OLE1DDE); err == nil {
			defer windows.CoUninitialize()
		}
		result, _, err := shellExecuteEx.Call(uintptr(unsafe.Pointer(&info)))
		if result != 0 {
			err = nil
		}
		done <- err
	}()
	if err := <-done; errors.Is(err, syscall.Errno(windows.ERROR_CANCELLED)) {
		return volumeLabel{}, fail("Windows got no permission, the label stays")
	} else if err != nil {
		return volumeLabel{}, err
	}
	if info.process != 0 {
		_, _ = windows.WaitForSingleObject(info.process, labelToolWait)
		_ = windows.CloseHandle(info.process)
	}
	found, err := readLabel(drive)
	if err == nil && !strings.EqualFold(found.Label, label) { // a FAT nagybetűsít
		return volumeLabel{}, fail("Windows didn't change the label")
	}
	return found, err
}
