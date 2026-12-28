package main

import (
	"encoding/json"
	"os"
	"runtime"
	"testing"
)

// A Windows a nevében: a CI-ben a valódi Windowson is ez fut.
func TestWindowsAndLinuxMemory(t *testing.T) {
	code, data := ask(t, map[string]string{"action": "memory"}, nil)
	if runtime.GOOS != "windows" && runtime.GOOS != "linux" {
		if code != 400 {
			t.Fatalf("%d %s", code, data)
		}
		return
	}
	var state computerState
	if err := json.Unmarshal(data, &state); err != nil || code != 200 {
		t.Fatalf("%d %s", code, data)
	}
	t.Logf("%s", data)
	m := state.Memory
	if m["MemTotal"] < 256<<20 || m["MemAvailable"] == 0 || m["MemAvailable"] > m["MemTotal"] || m["Cached"] == 0 || m["Cached"] > m["MemTotal"] || m["SwapFree"] > m["SwapTotal"] {
		t.Fatalf("memory: %v", m)
	}
	if _, found := m["SwapTotal"]; !found {
		t.Fatal("no swap")
	}
	if total, _ := memoryInfo(); total/1024 != m["MemTotal"]/1024 { // az Info panel ugyanennyit mutat
		t.Fatalf("%d and %d", total, m["MemTotal"])
	}
	if host, _ := os.Hostname(); state.Host != host || state.User == "" || state.Processes < 2 || state.CPUs < runtime.NumCPU() || state.Uptime < 1 {
		t.Fatalf("%+v", state)
	}
	if runtime.GOOS == "windows" {
		if state.Busy == nil || *state.Busy < 0 || *state.Busy > 100 || state.Load != nil {
			t.Fatalf("%+v", state)
		}
	} else if len(state.Load) != 3 || state.Busy != nil {
		t.Fatalf("%+v", state)
	}
}
