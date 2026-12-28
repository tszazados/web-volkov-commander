//go:build !linux && !windows

package main

func readComputer() (computerState, error) {
	return computerState{}, fail("This system doesn't tell it")
}
