//go:build !windows

package main

var errNoLabels = fail("Only the drives of a Windows computer have a label that can be changed")

func labelledDrive(string) (string, error)                       { return "", errNoLabels }
func readLabel(string) (volumeLabel, error)                      { return volumeLabel{}, errNoLabels }
func changeLabel(volumeLabel, string, bool) (volumeLabel, error) { return volumeLabel{}, errNoLabels }
