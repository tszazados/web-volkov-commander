//go:build !windows

package main

import (
	"os"
	"syscall"
)

func ownedByUs(info os.FileInfo) bool {
	stat, ok := info.Sys().(*syscall.Stat_t)
	return ok && int(stat.Uid) == os.Getuid()
}

// Ilyen attribútumok csak Windowson vannak.
func fileAttributes(os.FileInfo) *uint32 { return nil }

func setFileAttributes(string, uint32, uint32) error {
	return fail("There are no such attributes here")
}
