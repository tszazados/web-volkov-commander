package main

import "os"

func ownedByUs(os.FileInfo) bool { return true } // Windowson a saját Temp mappánkban van
