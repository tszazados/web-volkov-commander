package main

// A 7z és a rar módosítása a gépen lévő 7-Zip és WinRAR programjával (a rar formátum írására más nem is
// jogosult). Egy átmeneti másolaton dolgoznak; az eredmény csak akkor lép az eredeti helyére, ha a saját
// olvasónk szerint pontosan az van benne, aminek lennie kell.

import (
	"bytes"
	"errors"
	"fmt"
	"io"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"sort"
	"strings"
	"time"
)

// archiver: a program, amelyik ilyen archívumot készít; "", ha nincs a gépen.
func archiver(container string) string {
	names, folders := []string{"7zz", "7z", "7za"}, []string{"7-Zip"}
	if container == "rar" {
		names, folders = []string{"rar"}, []string{"WinRAR"}
	}
	places := []string{}
	if own, err := os.Executable(); err == nil { // a segédprogram mellé is oda lehet tenni
		places = append(places, filepath.Dir(own))
	}
	if runtime.GOOS == "windows" {
		for _, variable := range []string{"ProgramW6432", "ProgramFiles", "ProgramFiles(x86)"} {
			if root := os.Getenv(variable); root != "" {
				places = append(places, filepath.Join(root, folders[0]))
			}
		}
	} else {
		places = append(places, "/usr/local/bin", "/usr/bin", "/usr/sbin", "/bin", "/opt/homebrew/bin")
	}
	for _, name := range names {
		if found, err := exec.LookPath(name); err == nil {
			return found
		}
		for _, place := range places {
			if found, err := exec.LookPath(filepath.Join(place, name)); err == nil {
				return found
			}
		}
	}
	return ""
}

func missingArchiver(container string) error {
	where := "this computer"
	if serverMode {
		where = "the server"
	}
	if container == "rar" {
		return fail("Rar archives can only be changed if WinRAR (rar) is installed on " + where)
	}
	return fail("7z archives can only be changed if 7-Zip is installed on " + where)
}

// writeWithTool: az archívum új tartalma az outputba.
func (a *archiveFiles) writeWithTool(output io.Writer, state *commitState, report func() error) error {
	program := archiver(a.kind.container)
	if program == "" {
		return missingArchiver(a.kind.container)
	}
	password, err := a.sealing()
	if err != nil {
		return err
	}
	folder, err := os.MkdirTemp("", "commander-")
	if err != nil {
		return err
	}
	defer os.RemoveAll(folder)
	tool := toolRun{a, program, password, folder, filepath.Join(folder, "archive."+a.kind.container), state, report}

	if a.opened != nil {
		if err := tool.fetch(); err != nil {
			return err
		}
	}
	stage := filepath.Join(folder, "files")
	if err := os.Mkdir(stage, 0o700); err != nil {
		return err
	}
	removals, additions := a.changes()
	if len(removals) > 0 {
		if err := tool.remove(removals); err != nil {
			return err
		}
	}
	if len(additions) > 0 {
		if err := tool.stage(stage, additions); err != nil {
			return err
		}
		if err := tool.add(stage); err != nil {
			return err
		}
	}
	state.item = -1
	if err := tool.check(); err != nil {
		return err
	}
	result, err := os.Open(tool.file)
	if err != nil {
		return err
	}
	defer result.Close()
	_, err = io.Copy(output, &countingReader{result, func(int) error { return report() }})
	return err
}

// changes: mit kell törölni, és mit kell hozzáadni. Az átnevezett tétel mindkettő.
func (a *archiveFiles) changes() (removals []string, additions []*node) {
	current := map[string]*node{}
	var collect func(n *node)
	collect = func(n *node) {
		if n.parent != nil {
			path := n.path()
			current[path] = n
			same := n.index >= 0 && n.content == nil && !n.touched && a.entries[n.index].Name == path
			if !same && !n.implied {
				additions = append(additions, n)
			}
		}
		for _, child := range n.children {
			collect(child)
		}
	}
	collect(a.root)
	sort.Slice(additions, func(i, j int) bool { return additions[i].order() < additions[j].order() })
	seen := map[string]bool{}
	for _, entry := range a.entries {
		now := current[entry.Name]
		if entry.Skip || entry.Name == "" || seen[entry.Name] || (now != nil && now.dir() == entry.Dir) {
			continue
		}
		seen[entry.Name] = true
		removals = append(removals, entry.Name)
	}
	return removals, additions
}

type toolRun struct {
	archive  *archiveFiles
	program  string
	password string
	folder   string
	file     string
	state    *commitState
	report   func() error
}

func (t toolRun) fetch() error {
	source, err := t.archive.host.OpenFile(t.archive.file, os.O_RDONLY, 0)
	if err != nil {
		return err
	}
	defer source.Close()
	target, err := os.OpenFile(t.file, os.O_WRONLY|os.O_CREATE|os.O_EXCL, 0o600)
	if err != nil {
		return err
	}
	_, err = io.Copy(target, &countingReader{source, func(count int) error {
		t.state.done = min(t.state.done+int64(count), max(t.state.total, 0))
		return t.report()
	}})
	if closed := target.Close(); err == nil && closed != nil {
		err = writeProblem(closed)
	}
	return err
}

// stage: az új tételek egy mappába, amit a program egyben becsomagol.
func (t toolRun) stage(stage string, additions []*node) error {
	for _, n := range additions {
		t.state.item, t.state.bytes = n.item, 0
		target := filepath.Join(stage, filepath.FromSlash(n.path()))
		if err := t.stageOne(target, n); err != nil {
			if errors.Is(err, errAborted) || errors.As(err, new(passwordError)) {
				return err
			}
			return fail(n.path() + ": " + explain(err))
		}
	}
	for i := len(additions) - 1; i >= 0; i-- { // a mappák ideje a végén: a beléjük írás átállítaná
		if n := additions[i]; n.link == "" {
			_ = os.Chtimes(filepath.Join(stage, filepath.FromSlash(n.path())), n.stamp, n.stamp)
		}
	}
	return nil
}

func (t toolRun) stageOne(target string, n *node) error {
	if n.dir() {
		if err := os.MkdirAll(target, 0o755); err != nil {
			return err
		}
		return os.Chmod(target, n.mode.Perm()|0o700)
	}
	if err := os.MkdirAll(filepath.Dir(target), 0o755); err != nil {
		return err
	}
	if n.link != "" {
		return os.Symlink(n.link, target)
	}
	source, err := t.archive.openNode(n)
	if err != nil {
		return archiveProblem(err)
	}
	defer source.Close()
	file, err := os.OpenFile(target, os.O_WRONLY|os.O_CREATE|os.O_EXCL, 0o600)
	if err != nil {
		return err
	}
	_, err = io.Copy(file, &countingReader{source, func(count int) error {
		t.state.bytes += int64(count)
		return t.report()
	}})
	if closed := file.Close(); err == nil && closed != nil {
		err = writeProblem(closed)
	}
	if err == nil {
		err = os.Chmod(target, n.mode.Perm()|0o400)
	}
	return err
}

func (t toolRun) remove(names []string) error {
	list := filepath.Join(t.folder, "list.txt")
	text := strings.Builder{}
	for _, name := range names {
		if strings.ContainsAny(name, "\r\n\"") || (t.archive.kind.container == "rar" && strings.ContainsAny(name, "*?")) {
			return fail("This name can't be changed in the archive: " + name)
		}
		text.WriteString(filepath.FromSlash(name) + "\n")
	}
	if err := os.WriteFile(list, []byte(text.String()), 0o600); err != nil {
		return err
	}
	if t.archive.kind.container == "rar" {
		return t.run(t.folder, "d", "-y", "-idq", "-scFL", t.file, "@"+list)
	}
	return t.run(t.folder, "d", "-y", "-bd", "-spd", "-scsUTF-8", t.file, "@"+list)
}

func (t toolRun) add(stage string) error {
	if t.archive.kind.container == "rar" {
		arguments := []string{"a", "-y", "-idq", "-r", "-o+"}
		if runtime.GOOS != "windows" {
			arguments = append(arguments, "-ol")
		}
		return t.run(stage, append(arguments, t.file)...)
	}
	arguments := []string{"a", "-y", "-bd", "-t7z"}
	if runtime.GOOS != "windows" {
		arguments = append(arguments, "-snl")
	}
	if t.password != "" && (t.archive.hidden || t.archive.opened == nil) {
		arguments = append(arguments, "-mhe=on") // a nevek se látszódjanak
	}
	return t.run(stage, append(arguments, t.file, ".")...)
}

// run: a jelszó a bemeneten megy, mert a parancssort a gép más felhasználói is látják; a Windowson nem.
func (t toolRun) run(dir string, arguments ...string) error {
	input := ""
	if t.password != "" {
		option := "-p"
		if t.archive.kind.container == "rar" && (t.archive.hidden || t.archive.opened == nil) {
			option = "-hp"
		}
		if runtime.GOOS == "windows" {
			option += t.password
		} else {
			if strings.ContainsAny(t.password, "\r\n") {
				return errBadPassword
			}
			input = t.password + "\n" + t.password + "\n"
		}
		arguments = append(arguments[:1:1], append([]string{option}, arguments[1:]...)...)
	}
	command := exec.CommandContext(t.archive.session.ctx, t.program, arguments...)
	command.Dir = dir
	command.Env = append(os.Environ(), "LC_ALL=C.UTF-8")
	command.Stdin = strings.NewReader(input)
	output := &bytes.Buffer{}
	command.Stdout, command.Stderr = output, output
	command.WaitDelay = 5 * time.Second
	detachConsole(command)
	if err := command.Start(); err != nil {
		return fail("Can't start " + t.program + ": " + explain(err))
	}
	finished := make(chan error, 1)
	go func() { finished <- command.Wait() }()
	for {
		select {
		case err := <-finished:
			if t.archive.session.ctx.Err() != nil {
				return errAborted
			}
			var code *exec.ExitError
			if err == nil || (errors.As(err, &code) && code.ExitCode() == 1) { // 1: figyelmeztetés; a check dönt
				return nil
			}
			return fail(filepath.Base(t.program) + " failed: " + lastLines(output.String(), err))
		case <-time.After(heartbeatTime):
			if err := t.report(); err != nil {
				_ = command.Process.Kill()
				<-finished
				return err
			}
		}
	}
}

// lastLines: a program hibaüzenetének lényege.
func lastLines(output string, err error) string {
	lines := []string{}
	for _, line := range strings.FieldsFunc(output, func(char rune) bool { return char == '\n' || char == '\r' }) {
		if line = strings.TrimSpace(line); line != "" {
			lines = append(lines, line)
		}
	}
	for _, line := range lines {
		if strings.Contains(strings.ToLower(line), "error") {
			return line
		}
	}
	if len(lines) > 0 {
		return lines[len(lines)-1]
	}
	return err.Error()
}

// check: az elkészült fájlban pontosan az van-e, amit a Commander mutat.
func (t toolRun) check() error {
	info, err := os.Stat(t.file)
	if errors.Is(err, os.ErrNotExist) {
		return fail("The last file can't be removed from this kind of archive")
	} else if err != nil {
		return err
	}
	session := newArchiveSession(t.archive.session.ctx)
	defer session.close()
	session.passwords[t.file] = t.password
	result, err := openArchive(session, localFiles{}, t.file, t.file, info)
	if err != nil {
		return fail("The new archive can't be read: " + explain(err))
	}
	expected, found := listing(t.archive.root), listing(result.root)
	for path, size := range expected {
		if got, exists := found[path]; !exists || (got != size && size >= 0 && got >= 0) {
			return fail(fmt.Sprintf("The new archive is wrong at %s; nothing was changed", path))
		}
	}
	for path := range found {
		if _, exists := expected[path]; !exists {
			return fail(fmt.Sprintf("The new archive is wrong at %s; nothing was changed", path))
		}
	}
	return nil
}

// listing: a fájlok és a méretük; linknél és kemény linknél -1.
func listing(root *node) map[string]int64 {
	result := map[string]int64{}
	var collect func(n *node)
	collect = func(n *node) {
		if !n.dir() {
			size := n.size
			if n.link != "" || !n.mode.IsRegular() {
				size = -1
			}
			result[n.path()] = size
		}
		for _, child := range n.children {
			collect(child)
		}
	}
	collect(root)
	return result
}
