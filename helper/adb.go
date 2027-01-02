package main

// Android-telefonok az adb-n át: a Google adb programjának a gépen futó kiszolgálójával beszélünk (127.0.0.1:5037), az tartja a
// kapcsolatot a telefonnal. A telefon fájljai "net:adb-Típus/útvonal" alakban látszanak, mint egy hálózati kapcsolaté.

import (
	"bytes"
	"context"
	"encoding/binary"
	"errors"
	"fmt"
	"io"
	"net"
	"os"
	"os/exec"
	"path/filepath"
	"regexp"
	"runtime"
	"slices"
	"strconv"
	"strings"
	"sync"
	"time"
)

const (
	phonePrefix    = "adb-"
	phoneHome      = "/sdcard"
	adbDialTime    = 300 * time.Millisecond // ugyanezen a gépen van; a Windows a csukott portra másodpercekig várna
	adbAnswerTime  = 10 * time.Second
	adbStartTime   = 20 * time.Second
	adbFinishTime  = 60 * time.Second
	adbIdleTime    = 30 * time.Second
	adbIdle        = 4
	adbPacket      = 32 << 10
	adbMostProblem = 4 << 10
)

var (
	errNoADB     = errors.New("adb is not running")
	errPhoneLost = apiError{message: "The connection to the phone was lost", lost: true}
	adbAddress   = net.JoinHostPort("127.0.0.1", adbPort())
	adbModel     = regexp.MustCompile(` model:(\S+)`)
	adbTransport = regexp.MustCompile(` transport_id:(\S+)`)
	adbStarting  sync.Mutex
)

func adbPort() string {
	if port, err := strconv.ParseUint(os.Getenv("ANDROID_ADB_SERVER_PORT"), 10, 16); err == nil && port > 0 {
		return strconv.FormatUint(port, 10)
	}
	return "5037"
}

// adbRefusal: az adb vagy a telefon hibaüzenete.
type adbRefusal struct{ message string }

func (e adbRefusal) Error() string { return e.message }

// ------------------------------------------------------------------ Az adb kiszolgálója

func adbDial() (net.Conn, error) {
	conn, err := net.DialTimeout("tcp", adbAddress, adbDialTime)
	if err != nil {
		return nil, errNoADB
	}
	return conn, nil
}

func adbText(conn net.Conn) (string, error) {
	var head [4]byte
	if _, err := io.ReadFull(conn, head[:]); err != nil {
		return "", err
	}
	length, err := strconv.ParseUint(string(head[:]), 16, 16)
	if err != nil {
		return "", fail("adb gave an answer that can't be understood")
	}
	text := make([]byte, length)
	_, err = io.ReadFull(conn, text)
	return string(text), err
}

// adbAsk: egy szolgáltatás kérése; utána a kapcsolat már azé.
func adbAsk(conn net.Conn, service string) error {
	if len(service) > 0xffff {
		return fail("The path is too long")
	}
	_ = conn.SetDeadline(time.Now().Add(adbAnswerTime))
	defer conn.SetDeadline(time.Time{})
	if _, err := fmt.Fprintf(conn, "%04x%s", len(service), service); err != nil {
		return err
	}
	var status [4]byte
	if _, err := io.ReadFull(conn, status[:]); err != nil {
		return err
	}
	switch string(status[:]) {
	case "OKAY":
		return nil
	case "FAIL":
		text, err := adbText(conn)
		if err != nil {
			return err
		}
		return adbRefusal{text}
	}
	return fail("adb gave an answer that can't be understood")
}

func adbHost(service string) (string, error) {
	conn, err := adbDial()
	if err != nil {
		return "", err
	}
	defer conn.Close()
	if err := adbAsk(conn, service); err != nil {
		return "", err
	}
	_ = conn.SetDeadline(time.Now().Add(adbAnswerTime))
	return adbText(conn)
}

type adbDevice struct{ serial, model, state, transport, name string }

// adbDevices: a csatlakoztatott telefonok. A nevük a típusuk; ha kettő egyforma van, a sorozatszámuk is.
func adbDevices() ([]adbDevice, error) {
	text, err := adbHost("host:devices-l")
	if err != nil {
		return nil, err
	}
	devices := []adbDevice{}
	same := map[string]int{}
	for _, line := range strings.Split(text, "\n") {
		serial, rest, _ := strings.Cut(strings.TrimSpace(line), " ")
		rest = strings.TrimSpace(rest)
		if serial == "" || rest == "" {
			continue
		}
		device := adbDevice{serial: serial, state: strings.Fields(rest)[0]}
		if strings.HasPrefix(rest, "no permissions") {
			device.state = "no permissions"
		}
		if match := adbModel.FindStringSubmatch(line); match != nil {
			device.model = match[1]
		}
		if match := adbTransport.FindStringSubmatch(line); match != nil {
			device.transport = match[1]
		}
		device.name = phonePrefix + phoneName(device.model)
		if device.model == "" {
			device.name = phonePrefix + phoneName(serial)
		}
		same[device.name]++
		devices = append(devices, device)
	}
	for i := range devices {
		if same[devices[i].name] > 1 {
			devices[i].name += "-" + phoneName(devices[i].serial)
		}
	}
	return devices, nil
}

func phoneName(text string) string {
	return strings.Map(func(char rune) rune {
		if char < 0x80 && (char >= '0' && char <= '9' || char >= 'A' && char <= 'Z' || char >= 'a' && char <= 'z' || strings.ContainsRune("._-", char)) {
			return char
		}
		return '_'
	}, text)
}

// adbProgram: a Google adb programja; a segédprogram mellett csak a platform-tools mappában keressük, mert a letöltések közé egy
// weboldal is tehetne egy adb.exe-t.
func adbProgram() string {
	name := "adb"
	if runtime.GOOS == "windows" {
		name = "adb.exe"
	}
	if found, err := exec.LookPath("adb"); err == nil {
		return found
	}
	folders := []string{}
	for _, variable := range []string{"ANDROID_HOME", "ANDROID_SDK_ROOT"} {
		if folder := os.Getenv(variable); folder != "" {
			folders = append(folders, folder)
		}
	}
	if program, err := os.Executable(); err == nil {
		folders = append(folders, filepath.Dir(program))
	}
	if local := os.Getenv("LOCALAPPDATA"); local != "" {
		folders = append(folders, filepath.Join(local, "Android", "Sdk"))
	}
	if home, err := os.UserHomeDir(); err == nil {
		folders = append(folders, filepath.Join(home, "Android", "Sdk"), filepath.Join(home, "Library", "Android", "sdk"))
	}
	for _, folder := range append(folders, "/usr/lib/android-sdk", "/opt/android-sdk") {
		file := filepath.Join(folder, "platform-tools", name)
		if info, err := os.Stat(file); err == nil && info.Mode().IsRegular() {
			return file
		}
	}
	return ""
}

// startADB: hamis, ha nincs a gépen. A kiszolgáló tovább fut, ezért nem kaphat csövet: az nyitva maradna.
func startADB() (bool, error) {
	adbStarting.Lock()
	defer adbStarting.Unlock()
	if conn, err := adbDial(); err == nil {
		conn.Close()
		return true, nil
	}
	program := adbProgram()
	if program == "" {
		return false, nil
	}
	limit, cancel := context.WithTimeout(context.Background(), adbStartTime)
	defer cancel()
	command := exec.CommandContext(limit, program, "start-server")
	detachConsole(command)
	if err := command.Run(); err != nil {
		return true, fail("Can't start " + program + ": " + explain(err))
	}
	return true, nil
}

// phonesAction: a telefonok az Alt+F1-hez. Az adb-t csak a start indítja el: a meghajtók listája magától ne tegye.
func phonesAction(q request) (any, error) {
	devices, err := adbDevices()
	if errors.Is(err, errNoADB) && q.text("start") == "1" {
		found, startError := startADB()
		if startError != nil {
			return nil, startError
		}
		if !found {
			return map[string]any{"adb": false, "phones": []any{}}, nil
		}
		for range 15 { // a frissen indult adb-nek idő kell, amíg megtalálja a telefont, és az válaszol neki
			if devices, err = adbDevices(); err != nil || slices.ContainsFunc(devices, func(device adbDevice) bool { return device.state == "device" }) {
				break
			}
			time.Sleep(200 * time.Millisecond)
		}
	}
	if errors.Is(err, errNoADB) {
		return map[string]any{"adb": false, "phones": []any{}}, nil
	}
	if err != nil {
		return nil, err
	}
	phones := make([]map[string]any, len(devices))
	var wait sync.WaitGroup
	for i, device := range devices {
		title := strings.ReplaceAll(device.model, "_", " ")
		if title == "" {
			title = device.serial
		}
		phones[i] = map[string]any{"name": device.name, "title": title, "state": device.state, "problem": phoneProblem(device), "path": networkPrefix + device.name + phoneHome, "total": 0, "free": 0}
		if device.state != "device" {
			continue
		}
		wait.Add(1)
		go func() {
			defer wait.Done()
			if phone, err := phoneOf(device); err == nil {
				phones[i]["total"], phones[i]["free"] = phone.space(phoneHome)
			} else {
				phones[i]["problem"] = explain(err)
			}
		}()
	}
	wait.Wait()
	return map[string]any{"adb": true, "phones": phones}, nil
}

func phoneProblem(device adbDevice) string {
	switch device.state {
	case "device":
		return ""
	case "unauthorized", "authorizing":
		return "Allow USB debugging on the phone: the question is on its screen"
	case "no permissions":
		return "This computer doesn't let adb reach the phone (the udev rules are missing)"
	case "offline", "connecting":
		return "The phone doesn't answer: unplug it, and connect it again"
	}
	return "The phone is in " + device.state + " mode"
}

// ------------------------------------------------------------------ Egy telefon

type adbPhone struct {
	device adbDevice
	lists  bool // az ls_v2 (Android 11): a lista a nagy fájlok méretét is jól mondja
	lock   sync.Mutex
	idle   []*adbSync
	about  string
}

var (
	phones     = map[string]*adbPhone{} // sorozatszám és kapcsolat szerint: újra csatlakoztatva más rendszer is lehet rajta
	phonesLock sync.Mutex
)

// openPhone: a "net:adb-…" telefonja.
func openPhone(name string) (remoteFiles, error) {
	devices, err := adbDevices()
	if errors.Is(err, errNoADB) {
		return nil, apiError{message: `adb is not running: choose "Android phone" in the drive list`, lost: true}
	}
	if err != nil {
		return nil, err
	}
	for _, device := range devices {
		if device.name == name || name == phonePrefix+phoneName(device.model)+"-"+phoneName(device.serial) {
			if problem := phoneProblem(device); problem != "" {
				return nil, apiError{message: problem, lost: true}
			}
			phone, err := phoneOf(device)
			if err != nil {
				return nil, err
			}
			return adbFiles{phone, name}, nil
		}
	}
	if slices.ContainsFunc(devices, func(device adbDevice) bool { return device.name == name+"-"+phoneName(device.serial) }) {
		return nil, fail("There are more phones of this kind: choose one in the drive list")
	}
	return nil, apiError{message: "The phone " + strings.TrimPrefix(name, phonePrefix) + " is not connected", lost: true}
}

func phoneOf(device adbDevice) (*adbPhone, error) {
	key := device.serial + " " + device.transport
	phonesLock.Lock()
	defer phonesLock.Unlock()
	if phone := phones[key]; phone != nil {
		return phone, nil
	}
	text, err := adbHost("host-serial:" + device.serial + ":features")
	if err != nil {
		return nil, phoneError(err)
	}
	features := strings.Split(strings.TrimSpace(text), ",")
	if !slices.Contains(features, "shell_v2") || !slices.Contains(features, "stat_v2") {
		return nil, fail("This needs Android 8 or newer on the phone")
	}
	for old := range phones { // ugyanez a telefon korábbról
		if strings.HasPrefix(old, device.serial+" ") {
			delete(phones, old)
		}
	}
	phone := &adbPhone{device: device, lists: slices.Contains(features, "ls_v2")}
	phones[key] = phone
	return phone, nil
}

// phoneError: a megszakadt kapcsolatból a böngészőnek szóló hiba, amelynél újra próbálkozik.
func phoneError(err error) error {
	var refusal adbRefusal
	switch {
	case err == nil:
		return nil
	case errors.As(err, &refusal):
		if strings.Contains(refusal.message, "not found") || strings.Contains(refusal.message, "offline") || strings.Contains(refusal.message, "closed") {
			return errPhoneLost
		}
		return fail("adb: " + refusal.message)
	case errors.Is(err, io.EOF), errors.Is(err, io.ErrUnexpectedEOF), errors.Is(err, errNoADB), errors.As(err, new(*net.OpError)):
		return errPhoneLost
	}
	return err
}

func (p *adbPhone) open(service string) (net.Conn, error) {
	conn, err := adbDial()
	if err != nil {
		return nil, phoneError(err)
	}
	for _, step := range []string{"host:transport:" + p.device.serial, service} {
		if err := adbAsk(conn, step); err != nil {
			conn.Close()
			return nil, phoneError(err)
		}
	}
	return conn, nil
}

// ------------------------------------------------------------------ Parancsok a telefonon

// A shell_v2 csomagjai: egy bájt a fajtájuk, négy a hosszuk.
const (
	shellIn = iota
	shellOut
	shellProblem
	shellExit
	shellCloseIn
)

type adbShell struct {
	conn    net.Conn
	left    int // a mostani kimeneti csomagból ennyi van még hátra
	problem bytes.Buffer
	err     error // a vége után: io.EOF, vagy ami történt
}

// quoted: a telefon shelljének; csak ezzel kerülhet név egy parancsba.
func quoted(text string) string { return "'" + strings.ReplaceAll(text, "'", `'\''`) + "'" }

func (p *adbPhone) shell(command string) (*adbShell, error) {
	conn, err := p.open("shell,v2,raw:" + command)
	if err != nil {
		return nil, err
	}
	return &adbShell{conn: conn}, nil
}

// Read: a parancs kimenete; a végén io.EOF, ha sikerült, különben a hibája.
func (s *adbShell) Read(into []byte) (int, error) {
	for s.err == nil {
		if s.left > 0 {
			count, err := s.conn.Read(into[:min(len(into), s.left)])
			s.left -= count
			if err != nil {
				s.err = phoneError(err)
			}
			if count > 0 {
				return count, nil
			}
			continue
		}
		var head [5]byte
		if _, err := io.ReadFull(s.conn, head[:]); err != nil {
			s.err = phoneError(err)
			break
		}
		length := int(binary.LittleEndian.Uint32(head[1:]))
		switch head[0] {
		case shellOut:
			s.left = length
		case shellExit:
			code := make([]byte, 1)
			if _, err := io.ReadFull(s.conn, code); err != nil {
				s.err = phoneError(err)
			} else if s.err = io.EOF; code[0] != 0 {
				s.err = commandProblem(s.problem.String())
			}
		default:
			room := int64(max(0, adbMostProblem-s.problem.Len()))
			taken, err := io.CopyN(&s.problem, s.conn, min(int64(length), room))
			if err == nil {
				_, err = io.CopyN(io.Discard, s.conn, int64(length)-taken)
			}
			if err != nil {
				s.err = phoneError(err)
			}
		}
	}
	return 0, s.err
}

func (s *adbShell) packet(kind byte, data []byte) error {
	packet := make([]byte, 5, 5+len(data))
	packet[0] = kind
	binary.LittleEndian.PutUint32(packet[1:], uint32(len(data)))
	_, err := s.conn.Write(append(packet, data...))
	return phoneError(err)
}

// commandProblem: a telefon parancsainak üzenetéből a mi hibánk; üres, ha a parancs csak annyit mondott, hogy nem.
func commandProblem(text string) error {
	switch {
	case strings.Contains(text, "No such file"), strings.Contains(text, "Not a directory"), strings.Contains(text, "nonexistent"):
		return os.ErrNotExist
	case strings.Contains(text, "Permission denied"), strings.Contains(text, "Operation not permitted"):
		return os.ErrPermission
	case strings.Contains(text, "File exists"):
		return os.ErrExist
	}
	line, _, _ := strings.Cut(strings.TrimSpace(text), "\n")
	if line = strings.TrimSpace(line[strings.LastIndex(line, ": ")+1:]); line == "" {
		return errRefusedByPhone
	}
	return fail(capitalize(strings.TrimPrefix(line, ": ")))
}

var errRefusedByPhone = fail("The phone refused the operation")

func (p *adbPhone) run(command string) (string, error) {
	shell, err := p.shell(command)
	if err != nil {
		return "", err
	}
	defer shell.conn.Close()
	output, err := io.ReadAll(shell)
	return string(output), err
}

// describe: az Info panelre.
func (p *adbPhone) describe() string {
	p.lock.Lock()
	about := p.about
	p.lock.Unlock()
	if about != "" {
		return about
	}
	about = strings.ReplaceAll(p.device.model, "_", " ")
	version, err := p.run("getprop ro.build.version.release")
	if err != nil {
		return about
	}
	about += ", Android " + strings.TrimSpace(version)
	p.lock.Lock()
	p.about = about
	p.lock.Unlock()
	return about
}

// ------------------------------------------------------------------ A fájlok adatai (sync)

// adbSync: a sync szolgáltatás egy kapcsolata; egymás után sok kérdésre válaszol.
type adbSync struct {
	conn  net.Conn
	timer *time.Timer
}

func (c *adbSync) ask(kind, name string) error {
	if len(name) > 1024 {
		return fail("The path is too long")
	}
	_, err := c.conn.Write(syncRequest(kind, name))
	return err
}

func syncRequest(kind, name string) []byte {
	request := binary.LittleEndian.AppendUint32([]byte(kind), uint32(len(name)))
	return append(request, name...)
}

// sync: a work egy szabad kapcsolattal. Ha az közben megszakadt (kihúzták a telefont), még egyszer egy frissel.
func (p *adbPhone) sync(work func(c *adbSync) error) error {
	for {
		c := p.idleSync()
		reused := c != nil
		if !reused {
			conn, err := p.open("sync:")
			if err != nil {
				return err
			}
			c = &adbSync{conn: conn}
		}
		_ = c.conn.SetDeadline(time.Now().Add(adbFinishTime))
		err := work(c)
		if err == nil {
			p.keepSync(c)
			return nil
		}
		c.conn.Close()
		if err = phoneError(err); !reused || !connectionLost(err) {
			return err
		}
	}
}

func (p *adbPhone) idleSync() *adbSync {
	p.lock.Lock()
	defer p.lock.Unlock()
	if len(p.idle) == 0 {
		return nil
	}
	c := p.idle[len(p.idle)-1]
	p.idle = p.idle[:len(p.idle)-1]
	c.timer.Stop()
	return c
}

func (p *adbPhone) keepSync(c *adbSync) {
	p.lock.Lock()
	defer p.lock.Unlock()
	if len(p.idle) >= adbIdle {
		c.conn.Close()
		return
	}
	p.idle = append(p.idle, c)
	c.timer = time.AfterFunc(adbIdleTime, func() {
		p.lock.Lock()
		defer p.lock.Unlock()
		if at := slices.Index(p.idle, c); at >= 0 {
			p.idle = slices.Delete(p.idle, at, at+1)
			c.conn.Close()
		}
	})
}

type adbInfo struct {
	name   string
	size   int64
	mode   os.FileMode
	time   time.Time
	device uint64
	owner  string
}

func (i adbInfo) Name() string       { return i.name }
func (i adbInfo) Size() int64        { return i.size }
func (i adbInfo) Mode() os.FileMode  { return i.mode }
func (i adbInfo) ModTime() time.Time { return i.time }
func (i adbInfo) IsDir() bool        { return i.mode.IsDir() }
func (i adbInfo) Sys() any           { return ownerName(i.owner) }

const statLength = 72 // a fajtával együtt; a listában utána a név hossza és a név jön

// statInfo: az LST2, a STA2 és a DNT2 közös része: hiba, eszköz, inode, mód, linkek, uid, gid, méret, három idő.
func statInfo(raw []byte, name string) (adbInfo, error) {
	number, mode := binary.LittleEndian, binary.LittleEndian.Uint32(raw[24:])
	switch code := number.Uint32(raw[4:]); code {
	case 0:
	case 2, 20: // ENOENT, ENOTDIR
		return adbInfo{}, os.ErrNotExist
	case 1, 13: // EPERM, EACCES
		return adbInfo{}, os.ErrPermission
	case 40:
		return adbInfo{}, fail("Too many links")
	default:
		return adbInfo{}, fail("The phone can't read this (error " + strconv.Itoa(int(code)) + ")")
	}
	info := adbInfo{name: name, device: number.Uint64(raw[8:]), size: int64(number.Uint64(raw[40:])), time: time.Unix(int64(number.Uint64(raw[56:])), 0), mode: fromUnixMode(mode), owner: androidOwner(number.Uint32(raw[32:]), number.Uint32(raw[36:]))}
	switch mode & 0o170000 {
	case 0o100000:
	case 0o040000:
		info.mode |= os.ModeDir
	case 0o120000:
		info.mode |= os.ModeSymlink
	default:
		info.mode |= os.ModeIrregular
	}
	return info, nil
}

type statAnswer struct {
	info adbInfo
	err  error
}

// stats: sok fájl adatai egyetlen oda-vissza úttal; follow: a linkek céljáé.
func (p *adbPhone) stats(names []string, follow bool) ([]statAnswer, error) {
	kind := map[bool]string{true: "STA2", false: "LST2"}[follow]
	answers := make([]statAnswer, len(names))
	err := p.sync(func(c *adbSync) error {
		requests := []byte{}
		for _, name := range names {
			if len(name) > 1024 {
				return fail("The path is too long")
			}
			requests = append(requests, syncRequest(kind, name)...)
		}
		sent := make(chan error, 1)
		go func() { // közben olvasunk, különben egymásra várnánk
			_, err := c.conn.Write(requests)
			sent <- err
		}()
		raw := make([]byte, statLength)
		for i, name := range names {
			if _, err := io.ReadFull(c.conn, raw); err != nil {
				return err
			}
			if string(raw[:4]) != kind {
				return fail("adb gave an answer that can't be understood")
			}
			answers[i].info, answers[i].err = statInfo(raw, name[strings.LastIndex(name, "/")+1:])
		}
		return <-sent
	})
	return answers, err
}

// list: egy mappa tételei a . és a .. nélkül; amelyiknek az adatait a telefon nem adja ki, az csak a nevével.
func (p *adbPhone) list(dir string) ([]os.FileInfo, error) {
	kind, item, head := "LIST", "DENT", 16
	if p.lists {
		kind, item, head = "LIS2", "DNT2", statLength
	}
	entries, names, opened := []os.FileInfo{}, []string{}, false
	err := p.sync(func(c *adbSync) error {
		entries, names, opened = entries[:0], names[:0], false
		if err := c.ask(kind, dir); err != nil {
			return err
		}
		raw := make([]byte, head+4)
		for {
			if _, err := io.ReadFull(c.conn, raw); err != nil {
				return err
			}
			if string(raw[:4]) == "DONE" {
				return nil
			}
			length := binary.LittleEndian.Uint32(raw[head:])
			if string(raw[:4]) != item || length > 1<<16 {
				return fail("adb gave an answer that can't be understood")
			}
			text := make([]byte, length)
			if _, err := io.ReadFull(c.conn, text); err != nil {
				return err
			}
			opened = true
			name := string(text)
			if name == "" || name == "." || name == ".." || strings.ContainsAny(name, "/\x00") {
				continue
			}
			if !p.lists {
				names = append(names, strings.TrimSuffix(dir, "/")+"/"+name)
				continue
			}
			info, err := statInfo(raw, name)
			if err != nil {
				info = adbInfo{name: name, mode: os.ModeIrregular, time: time.Unix(0, 0)}
			}
			entries = append(entries, info)
		}
	})
	if err != nil {
		return nil, err
	}
	if !opened { // a sync nem mondja meg, ha a mappát nem lehet olvasni
		_, err := p.run("ls -a " + quoted(dir) + " > /dev/null")
		return entries, err
	}
	if len(names) > 0 {
		answers, err := p.stats(names, false)
		if err != nil {
			return nil, err
		}
		for i, answer := range answers {
			if errors.Is(answer.err, os.ErrNotExist) { // közben törölték
				continue
			}
			if answer.err != nil {
				answer.info = adbInfo{name: names[i][strings.LastIndex(names[i], "/")+1:], mode: os.ModeIrregular, time: time.Unix(0, 0)}
			}
			entries = append(entries, answer.info)
		}
	}
	return entries, nil
}
