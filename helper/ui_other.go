//go:build !windows && !linux

package main

func prepareConsole() {}

func startProblem(string) {}

func alreadyRunning() bool { return false }

func runUI() { select {} }
