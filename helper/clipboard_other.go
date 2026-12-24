//go:build !windows

package main

func putOnClipboard([]string, bool) (uint32, error) {
	return 0, fail("Only the Windows helper can put files on the clipboard")
}

func clipboardSerial() uint32 { return 0 }
