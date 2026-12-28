package main

import (
	"time"
	"unsafe"

	"golang.org/x/sys/windows"
)

var (
	getPerformanceInfo = kernel32.NewProc("K32GetPerformanceInfo")
	getSystemTimes     = kernel32.NewProc("GetSystemTimes")
)

const busySample = 300 * time.Millisecond // ennyi idő alatt mérjük a processzorok kihasználtságát

// A PERFORMANCE_INFORMATION; a méretek lapokban.
type performanceInfo struct {
	size                                               uint32
	commitTotal, commitLimit, commitPeak               uintptr
	physicalTotal, physicalAvailable, systemCache      uintptr
	kernelTotal, kernelPaged, kernelNonpaged, pageSize uintptr
	handles, processes, threads                        uint32
}

// A SYSTEM_PAGEFILE_INFORMATION; ez is lapokban.
type pageFileInfo struct {
	next, total, used, peak uint32
	name                    windows.NTUnicodeString
}

func readComputer() (computerState, error) {
	var info performanceInfo
	info.size = uint32(unsafe.Sizeof(info))
	if result, _, err := getPerformanceInfo.Call(uintptr(unsafe.Pointer(&info)), uintptr(info.size)); result == 0 {
		return computerState{}, err
	}
	page := uint64(info.pageSize)
	state := computerState{
		Memory: map[string]uint64{
			"MemTotal": uint64(info.physicalTotal) * page, "MemAvailable": uint64(info.physicalAvailable) * page, "Cached": uint64(info.systemCache) * page,
		},
		Uptime:    int64(windows.DurationSinceBoot().Seconds()),
		Processes: int(info.processes),
		CPUs:      int(windows.GetActiveProcessorCount(windows.ALL_PROCESSOR_GROUPS)),
		Busy:      processorsBusy(),
	}
	if total, used, ok := pageFiles(); ok {
		state.Memory["SwapTotal"], state.Memory["SwapFree"] = total*page, (total-min(used, total))*page
	}
	return state, nil
}

// pageFiles: az összes lapozófájl mérete és foglalt része, lapokban.
func pageFiles() (total, used uint64, ok bool) {
	buffer := make([]uint64, 2048) // uint64, hogy a szerkezet jó címre essen
	size := uint32(len(buffer) * 8)
	var length uint32
	if err := windows.NtQuerySystemInformation(windows.SystemPageFileInformation, unsafe.Pointer(&buffer[0]), size, &length); err != nil {
		return 0, 0, false
	}
	entry := uint32(unsafe.Sizeof(pageFileInfo{}))
	for offset := uint32(0); offset+entry <= min(length, size); {
		file := (*pageFileInfo)(unsafe.Add(unsafe.Pointer(&buffer[0]), offset))
		total += uint64(file.total)
		used += uint64(file.used)
		if file.next == 0 {
			break
		}
		offset += file.next
	}
	return total, used, true // lapozófájl nélkül nulla
}

func processorsBusy() *int {
	idle, all, ok := processorTimes()
	if !ok {
		return nil
	}
	time.Sleep(busySample)
	idleAfter, allAfter, ok := processorTimes()
	if !ok || allAfter <= all {
		return nil
	}
	busy := 100 - int((idleAfter-idle)*100/(allAfter-all))
	busy = max(0, min(100, busy))
	return &busy
}

func processorTimes() (idle, all uint64, ok bool) {
	var idleTime, kernel, user windows.Filetime // a kernel ideje az üresjáratot is tartalmazza
	result, _, _ := getSystemTimes.Call(uintptr(unsafe.Pointer(&idleTime)), uintptr(unsafe.Pointer(&kernel)), uintptr(unsafe.Pointer(&user)))
	ticks := func(t windows.Filetime) uint64 { return uint64(t.HighDateTime)<<32 | uint64(t.LowDateTime) }
	return ticks(idleTime), ticks(kernel) + ticks(user), result != 0
}
