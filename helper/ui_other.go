//go:build !windows && !linux

package main

func prepareConsole() {}

func autostartEnabled() bool { return false }

func setAutostart(bool) error { return nil }

func startProblem(string) {}

func alreadyRunning() bool { return false }

func replaceOlder() bool { return false }

func runUI() { select {} }
