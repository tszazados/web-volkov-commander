package main

// A böngészőben futó bemutató (demo_js.go) „gépe": egyetlen, a memóriában lévő lemez.

import (
	"os"
	"path/filepath"
	"strings"
)

type mount struct{ Device, Path, Type string }

const demoDisk = 64 << 20 // ugyanennyi a demo/disk.js korlátja

var demoMount = mount{"memory", "/", "demo"}

func mountOf(string) mount { return demoMount }

func trashMounts() []string { return []string{"/"} }

func pseudoFilesystem(string) bool { return false }

func diskSpace(string) (uint64, uint64) {
	used := uint64(0)
	_ = filepath.Walk("/", func(_ string, info os.FileInfo, err error) error {
		if err == nil && info.Mode().IsRegular() {
			used += uint64(info.Size())
		}
		return nil
	})
	return demoDisk, demoDisk - min(used, demoDisk)
}

func drives() []drive {
	total, free := diskSpace("/")
	return []drive{{Device: demoMount.Device, Path: toClient("/"), Type: demoMount.Type, Total: total, Free: free}}
}

func memoryInfo() (uint64, uint64) { return 640 << 10, 640 << 10 } // ennyi mindenkinek elég

func sameDevice(string, string) bool { return true }

func hardLinkKey(os.FileInfo) (string, bool) { return "", false }

func keepOwner(string, os.FileInfo) {}

func samePath(a, b string) bool { return filepath.Clean(a) == filepath.Clean(b) }

func hasPathPrefix(path, folder string) bool {
	return strings.HasPrefix(filepath.Clean(path)+"/", strings.TrimRight(filepath.Clean(folder), "/")+"/") && !samePath(path, folder)
}
