package main

// Windows: a meghajtók a GetLogicalDrives szerint; a rendszerhívások a szabványos syscall csomaggal.

import (
	"os"
	"path/filepath"
	"strings"
	"syscall"
	"unsafe"
)

type mount struct{ Device, Path, Type string }

var (
	kernel32             = syscall.NewLazyDLL("kernel32.dll")
	getLogicalDrives     = kernel32.NewProc("GetLogicalDrives")
	getDiskFreeSpaceEx   = kernel32.NewProc("GetDiskFreeSpaceExW")
	getVolumeInformation = kernel32.NewProc("GetVolumeInformationW")
	getDriveType         = kernel32.NewProc("GetDriveTypeW")
	globalMemoryStatusEx = kernel32.NewProc("GlobalMemoryStatusEx")
)

const driveRemote, driveCDROM, driveNoRoot = 4, 5, 1

func volume(path string) string {
	return strings.ToUpper(filepath.VolumeName(path))
}

func mountOf(path string) mount {
	name := volume(path)
	if name == "" {
		return mount{}
	}
	label, kind := volumeInfo(name + `\`)
	return mount{Device: label, Path: name + `\`, Type: kind}
}

func pseudoFilesystem(string) bool { return false }

func diskSpace(path string) (uint64, uint64) {
	if path == "" {
		return 0, 0
	}
	pointer, err := syscall.UTF16PtrFromString(volume(path) + `\`)
	if err != nil {
		return 0, 0
	}
	var free, total, totalFree uint64
	result, _, _ := getDiskFreeSpaceEx.Call(uintptr(unsafe.Pointer(pointer)), uintptr(unsafe.Pointer(&free)), uintptr(unsafe.Pointer(&total)), uintptr(unsafe.Pointer(&totalFree)))
	if result == 0 {
		return 0, 0
	}
	return total, free
}

func volumeInfo(root string) (string, string) {
	pointer, err := syscall.UTF16PtrFromString(root)
	if err != nil {
		return "", ""
	}
	label := make([]uint16, 261)
	kind := make([]uint16, 261)
	result, _, _ := getVolumeInformation.Call(uintptr(unsafe.Pointer(pointer)), uintptr(unsafe.Pointer(&label[0])), 261, 0, 0, 0, uintptr(unsafe.Pointer(&kind[0])), 261)
	if result == 0 {
		return "", ""
	}
	return syscall.UTF16ToString(label), syscall.UTF16ToString(kind)
}

func drives() []drive {
	mask, _, _ := getLogicalDrives.Call()
	result := []drive{}
	for i := 0; i < 26; i++ {
		if mask&(1<<i) == 0 {
			continue
		}
		letter := string(rune('A' + i))
		root := letter + `:\`
		pointer, _ := syscall.UTF16PtrFromString(root)
		kind, _, _ := getDriveType.Call(uintptr(unsafe.Pointer(pointer)))
		if kind == driveNoRoot {
			continue
		}
		total, free := diskSpace(root)
		if total == 0 && kind == driveCDROM { // üres lemezmeghajtó
			continue
		}
		label, filesystem := volumeInfo(root)
		if label == "" && kind == driveRemote {
			label = "network"
		}
		result = append(result, drive{Device: label, Path: prefix + "/" + letter + ":", Type: filesystem, Total: total, Free: free})
	}
	return result
}

type memoryStatus struct {
	Length, MemoryLoad                                 uint32
	TotalPhys, AvailPhys, TotalPageFile, AvailPageFile uint64
	TotalVirtual, AvailVirtual, AvailExtendedVirtual   uint64
}

func memoryInfo() (uint64, uint64) {
	status := memoryStatus{Length: uint32(unsafe.Sizeof(memoryStatus{}))}
	result, _, _ := globalMemoryStatusEx.Call(uintptr(unsafe.Pointer(&status)))
	if result == 0 {
		return 0, 0
	}
	return status.TotalPhys, status.AvailPhys
}

func sameDevice(from, toDir string) bool {
	return volume(from) != "" && volume(from) == volume(toDir)
}

func hardLinkKey(os.FileInfo) (string, bool) { return "", false }

func keepOwner(string, os.FileInfo) {}

func samePath(a, b string) bool { return strings.EqualFold(filepath.Clean(a), filepath.Clean(b)) }

func hasPathPrefix(path, folder string) bool {
	clean := strings.ToLower(filepath.Clean(path)) + `\`
	outer := strings.TrimRight(strings.ToLower(filepath.Clean(folder)), `\`) + `\`
	return strings.HasPrefix(clean, outer) && !samePath(path, folder)
}

// fileAttributes: a fájl állítható attribútumai; nil, ha nem a gép saját fájlja.
func fileAttributes(info os.FileInfo) *uint32 {
	data, ok := info.Sys().(*syscall.Win32FileAttributeData)
	if !ok {
		return nil
	}
	found := data.FileAttributes & changeable
	return &found
}

func setFileAttributes(path string, set, clear uint32) error {
	pointer, err := syscall.UTF16PtrFromString(path)
	if err != nil {
		return err
	}
	old, err := syscall.GetFileAttributes(pointer)
	if err != nil {
		return err
	}
	// Csak ezek állíthatók a SetFileAttributes-szal; a többit (mappa, tömörített, titkosított) a rendszer megtartja.
	const settable = changeable | 0x100 | 0x1000 | 0x2000 // ideiglenes, offline, nem indexelt
	wanted := (old&settable | set) &^ clear
	if wanted == old&settable {
		return nil
	}
	if wanted == 0 {
		wanted = syscall.FILE_ATTRIBUTE_NORMAL
	}
	return syscall.SetFileAttributes(pointer, wanted)
}
