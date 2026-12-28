package main

import (
	"os"
	"path/filepath"
	"strconv"
	"strings"
)

func readComputer() (computerState, error) {
	state := computerState{Memory: map[string]uint64{}}
	values := memoryValues()
	for _, name := range []string{"MemTotal", "MemFree", "MemAvailable", "Buffers", "Cached", "SwapTotal", "SwapFree"} {
		if value, found := values[name]; found {
			state.Memory[name] = value
		}
	}
	if len(state.Memory) == 0 {
		return state, fail("This system doesn't tell it")
	}
	if load, err := os.ReadFile("/proc/loadavg"); err == nil {
		if fields := strings.Fields(string(load)); len(fields) >= 3 {
			state.Load = fields[:3]
		}
	}
	if uptime, err := os.ReadFile("/proc/uptime"); err == nil {
		seconds, _, _ := strings.Cut(string(uptime), " ")
		number, _ := strconv.ParseFloat(seconds, 64)
		state.Uptime = int64(number)
	}
	processes, _ := filepath.Glob("/proc/[0-9]*")
	state.Processes = len(processes)
	if cpus, err := os.ReadFile("/proc/cpuinfo"); err == nil {
		state.CPUs = strings.Count("\n"+string(cpus), "\nprocessor")
	}
	return state, nil
}
