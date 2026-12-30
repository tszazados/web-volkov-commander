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

func ownerIDs(info os.FileInfo) (uid, gid uint32, ok bool) {
	stat, ok := info.Sys().(*syscall.Stat_t)
	if !ok {
		return 0, 0, false
	}
	return stat.Uid, stat.Gid, true
}

// Ilyen attribútumok csak Windowson vannak.
func fileAttributes(os.FileInfo) *uint32 { return nil }

func setFileAttributes(string, uint32, uint32) error {
	return fail("There are no such attributes here")
}
