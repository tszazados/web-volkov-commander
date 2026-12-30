package main

import "os"

// ownerIDs: Windowson nincsenek ilyen számok.
func ownerIDs(os.FileInfo) (uid, gid uint32, ok bool) { return 0, 0, false }

func ownedByUs(os.FileInfo) bool { return true } // Windowson a saját Temp mappánkban van
