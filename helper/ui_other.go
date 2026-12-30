//go:build !windows && !linux

package main

func prepareConsole() {}

func autostartEnabled() bool { return false }

func setAutostart(bool) error { return nil }

func autostartSwitch(bool) error { return fail("Not supported here") }

func startProblem(string) {}

func alreadyRunning() bool { return false }

func replaceOlder() bool { return false }

const howToUpgrade = "Choose Upgrade in the Commander."

func restart(string) error { return fail("Not supported here") }

func runUI() { select {} }
