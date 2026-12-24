//go:build !windows && !linux

package main

func startCommand(string, string, uint16, uint16) (*job, error) {
	return nil, fail("Commands can't be run on this system yet")
}

func openFileWithProgram(string) error { return fail("Files can't be opened on this system yet") }
