package main

// Egy FTP- vagy FTPS-kapcsolat fájljai. Az FTP keveset árul el a fájlokról, és minden kiszolgáló máshogy:
// ahol lehet, a gépnek szánt listát kérjük (MLSD), különben az "ls -l" vagy a "dir" alakú listát értelmezzük.

import (
	"bufio"
	"errors"
	"io"
	"os"
	"path"
	"regexp"
	"strconv"
	"strings"
	"time"
	"unicode/utf8"
)

const (
	listingTime = 3 * time.Second // ennyi ideig hisszük el a legutóbbi listát egy-egy fájl adatainál
	placeTime   = 30 * time.Second
	maxLinks    = 10
)

func validUTF8(text string) bool { return utf8.ValidString(text) }

type ftpFiles struct {
	site string
	pool *ftpPool
}

type ftpInfo struct {
	name   string
	size   int64
	mode   os.FileMode
	time   time.Time
	target string // a link célja, ha tudjuk
	owner  string // "felhasználó:csoport", ha a lista elárulja
	rough  bool   // az idő csak percre vagy napra pontos
	locked bool   // a kiszolgáló szerint nem írható
}

func (i ftpInfo) Name() string       { return i.name }
func (i ftpInfo) Size() int64        { return i.size }
func (i ftpInfo) Mode() os.FileMode  { return i.mode }
func (i ftpInfo) ModTime() time.Time { return i.time }
func (i ftpInfo) IsDir() bool        { return i.mode.IsDir() }
func (i ftpInfo) Sys() any           { return ownerName(i.owner) }

type ftpListing struct {
	at      time.Time
	entries []os.FileInfo
}

// ------------------------------------------------------------------ Listák

// factsInfo: az MLSD és az MLST egy sora: "type=file;size=12;modify=20261223210500; név".
func factsInfo(line string) (info ftpInfo, name string, ok bool) {
	facts, name, found := strings.Cut(line, " ")
	if !found || !strings.Contains(facts, "=") {
		return info, "", false
	}
	info.time = time.Unix(0, 0)
	kind, mode, dir := "", os.FileMode(0), false
	owner, group := "", ""
	for _, fact := range strings.Split(facts, ";") {
		key, value, _ := strings.Cut(fact, "=")
		switch strings.ToLower(key) {
		case "type":
			kind = value
		case "size", "sizd":
			info.size, _ = strconv.ParseInt(value, 10, 64)
		case "modify":
			if stamp, err := parseStamp(value); err == nil {
				info.time = stamp
			}
		case "unix.mode":
			if bits, err := strconv.ParseUint(strings.TrimPrefix(value, "0o"), 8, 32); err == nil {
				mode = fromUnixMode(uint32(bits))
			}
		case "unix.ownername":
			owner = value
		case "unix.owner", "unix.uid": // ha név is van, az a fontosabb
			if owner == "" {
				owner = value
			}
		case "unix.groupname":
			group = value
		case "unix.group", "unix.gid":
			if group == "" {
				group = value
			}
		case "perm":
			info.locked = !strings.Contains(strings.ToLower(value), "w")
		}
	}
	if owner != "" {
		info.owner = joinOwner(owner, group)
	}
	lower := strings.ToLower(kind)
	switch {
	case lower == "cdir" || lower == "pdir":
		return info, "", false
	case lower == "dir":
		dir = true
	case strings.HasPrefix(lower, "os.unix=slink") || strings.HasPrefix(lower, "os.unix=symlink"):
		info.mode = os.ModeSymlink | 0o777
		if _, target, found := strings.Cut(kind, ":"); found {
			info.target = target
		}
		return info, name, true
	case lower != "file":
		info.mode = os.ModeIrregular
		return info, name, true
	}
	info.mode = mode
	if mode == 0 {
		info.mode = map[bool]os.FileMode{true: 0o755, false: 0o644}[dir]
	}
	if dir {
		info.mode |= os.ModeDir
	}
	return info, name, true
}

func parseStamp(value string) (time.Time, error) {
	value, _, _ = strings.Cut(value, ".")
	return time.ParseInLocation("20060102150405", value, time.UTC)
}

func fromUnixMode(bits uint32) os.FileMode {
	mode := os.FileMode(bits & 0o777)
	if bits&0o4000 != 0 {
		mode |= os.ModeSetuid
	}
	if bits&0o2000 != 0 {
		mode |= os.ModeSetgid
	}
	if bits&0o1000 != 0 {
		mode |= os.ModeSticky
	}
	return mode
}

var (
	unixLine = regexp.MustCompile(`^([-dlbcpsD])([-rwxsStTlL]{9})[+.@]?\s*\d*\s+(\S.*?\s+)??(?:\d+,\s*)?(\d+)\s+` +
		`([A-Za-z]{3}\s+\d{1,2}|\d{1,2}\s+[A-Za-z]{3}|\d{4}-\d\d-\d\d)\s+(\d{1,2}:\d\d|\d{4}) (.+)$`)
	dosLine = regexp.MustCompile(`^(\d\d)-(\d\d)-(\d{2,4})\s+(\d\d):(\d\d)\s*([AaPp][Mm])?\s+(<DIR>|<JUNCTION>|<SYMLINKD?>|[\d,.]+)\s+(.+)$`)
)

// listLine: a LIST egy sora; az idő a kiszolgáló órája szerint, UTC-nek véve.
func listLine(line string, now time.Time) (ftpInfo, bool) {
	if match := unixLine.FindStringSubmatch(line); match != nil {
		info := ftpInfo{name: match[7], time: listTime(match[5], match[6], now), rough: true}
		info.size, _ = strconv.ParseInt(match[4], 10, 64)
		if owner := strings.Fields(match[3]); len(owner) == 1 || len(owner) == 2 {
			info.owner = strings.Join(owner, ":")
		}
		for i, char := range match[2] {
			if char != '-' && char != 'S' && char != 'T' {
				info.mode |= 1 << (8 - i)
			}
		}
		for i, special := range []os.FileMode{os.ModeSetuid, os.ModeSetgid, os.ModeSticky} {
			if strings.ContainsRune("sStT", rune(match[2][i*3+2])) {
				info.mode |= special
			}
		}
		switch match[1] {
		case "d":
			info.mode |= os.ModeDir
		case "l":
			info.mode |= os.ModeSymlink
			if name, target, found := strings.Cut(info.name, " -> "); found {
				info.name, info.target = name, target
			}
		case "-":
		default:
			info.mode |= os.ModeIrregular
		}
		return info, true
	}
	if match := dosLine.FindStringSubmatch(line); match != nil {
		number := func(i int) int { value, _ := strconv.Atoi(match[i]); return value }
		year, hour := number(3), number(4)
		if year < 100 {
			year += 2000
			if year > now.Year()+1 {
				year -= 100
			}
		}
		if strings.EqualFold(match[6], "PM") && hour < 12 {
			hour += 12
		} else if strings.EqualFold(match[6], "AM") && hour == 12 {
			hour = 0
		}
		info := ftpInfo{name: match[8], mode: 0o644, rough: true, time: time.Date(year, time.Month(number(1)), number(2), hour, number(5), 0, 0, time.UTC)}
		switch {
		case match[7] == "<SYMLINK>":
			info.mode = os.ModeSymlink | 0o777
		case match[7][0] == '<':
			info.mode = os.ModeDir | 0o755
		default:
			info.size, _ = strconv.ParseInt(strings.NewReplacer(",", "", ".", "").Replace(match[7]), 10, 64)
		}
		return info, true
	}
	return ftpInfo{}, false
}

func listTime(day, clock string, now time.Time) time.Time {
	if stamp, err := time.Parse("2006-01-02 15:04", day+" "+clock); err == nil {
		return stamp
	}
	fields := strings.Fields(day)
	if fields[0][0] >= '0' && fields[0][0] <= '9' {
		fields[0], fields[1] = fields[1], fields[0]
	}
	if !strings.Contains(clock, ":") {
		stamp, err := time.Parse("Jan 2 2006", fields[0]+" "+fields[1]+" "+clock)
		if err != nil {
			return time.Unix(0, 0)
		}
		return stamp
	}
	// Év nélkül az utóbbi egy évre értjük; egy napot az időzónák miatt ráhagyunk.
	for year := now.UTC().Year() + 1; year > now.UTC().Year()-9; year-- {
		stamp, err := time.Parse("2006 Jan 2 15:04", strconv.Itoa(year)+" "+fields[0]+" "+fields[1]+" "+clock)
		if err == nil && stamp.Before(now.Add(25*time.Hour)) {
			return stamp
		}
	}
	return time.Unix(0, 0)
}

// lines: egy lista adatkapcsolatának sorai.
func (c *ftpConn) lines(command string) ([]string, error) {
	data, err := c.transfer(command, 0)
	if err != nil {
		return nil, err
	}
	result, scanner := []string{}, bufio.NewScanner(data)
	scanner.Buffer(nil, 1<<20)
	for scanner.Scan() {
		result = append(result, strings.TrimRight(scanner.Text(), "\r"))
	}
	if err := scanner.Err(); err != nil {
		data.abort()
		return nil, err
	}
	return result, data.finish(ftpAnswerTime) // a hiányos lista hiba: hiányos másolat lenne belőle
}

func (f ftpFiles) list(c *ftpConn, dir string) ([]os.FileInfo, error) {
	p := f.pool
	entries := []os.FileInfo{}
	add := func(info ftpInfo, raw string) {
		// Egy név nem vezethet ki a mappából.
		if raw == "" || raw == "." || raw == ".." || strings.ContainsAny(raw, "/\x00\r\n") {
			return
		}
		info.name = p.decodeName(raw)
		if info.target != "" {
			info.target = p.decode(info.target)
		}
		entries = append(entries, info)
	}
	if (p.feature("MLSD") || p.feature("MLST")) && !p.flag(&p.noMLSD) {
		lines, err := c.lines("MLSD " + p.encode(dir))
		if err == nil {
			for _, line := range lines {
				if info, name, ok := factsInfo(line); ok {
					add(info, name)
				}
			}
			return entries, nil
		}
		if !unsupported(err) {
			return nil, err
		}
		p.set(&p.noMLSD)
	}
	return entries, f.classicList(c, dir, add)
}

// classicList: LIST. A mappába előbb belépünk, mert a szóközös vagy kötőjeles útvonalat sok kiszolgáló félreérti.
func (f ftpFiles) classicList(c *ftpConn, dir string, add func(ftpInfo, string)) error {
	return c.inside(f.pool.encode(dir), func() error { return f.listHere(c, add) })
}

func (f ftpFiles) listHere(c *ftpConn, add func(ftpInfo, string)) error {
	p := f.pool
	var lines []string
	var err error
	if !p.flag(&p.noHidden) {
		lines, err = c.lines("LIST -a")
		if err != nil && !refused(err) {
			return err
		}
		if err != nil || !hasDot(lines) { // a -a kapcsolót nem ismeri, vagy fájlnévnek vette
			p.set(&p.noHidden)
		}
	}
	if p.flag(&p.noHidden) {
		if lines, err = c.lines("LIST"); err != nil {
			var answer ftpError
			if errors.As(err, &answer) && answer.code == 450 {
				return nil // üres mappa egyes kiszolgálókon
			}
			return err
		}
	}
	now, understood, strange := time.Now(), 0, 0
	parsed := []ftpInfo{}
	for _, line := range lines {
		if info, ok := listLine(line, now); ok {
			parsed = append(parsed, info)
			understood++
		} else if text := strings.ToLower(strings.TrimSpace(line)); text != "" && !strings.HasPrefix(text, "total") {
			strange++
		}
	}
	if strange > 0 && understood == 0 {
		return fail("Can't understand this server's directory list")
	}
	zone := f.zone(c, parsed)
	for _, info := range parsed {
		if info.time.Unix() != 0 {
			info.time = info.time.Add(zone)
		}
		add(info, info.name)
	}
	return nil
}

func hasDot(lines []string) bool {
	for _, line := range lines {
		if strings.HasSuffix(line, " .") {
			return true
		}
	}
	return false
}

// zone: a LIST a kiszolgáló helyi idejét írja, a zónát nem; egy fájl pontos (UTC) idejéből kiszámoljuk.
func (f ftpFiles) zone(c *ftpConn, entries []ftpInfo) time.Duration {
	p := f.pool
	p.lock.Lock()
	zone, known := p.zone, p.zoned
	p.lock.Unlock()
	if known || !p.feature("MDTM") {
		return zone
	}
	for _, info := range entries {
		if !info.mode.IsRegular() || info.time.Hour()+info.time.Minute() == 0 || strings.ContainsAny(info.name, "\r\n\x00") {
			continue
		}
		stamp, err := c.modified(info.name) // a CWD már ide lépett
		if err != nil {
			if !refused(err) {
				return zone
			}
			continue
		}
		difference := stamp.Sub(info.time).Round(15 * time.Minute)
		if difference.Abs() > 15*time.Hour {
			continue
		}
		p.lock.Lock()
		p.zone, p.zoned = difference, true
		p.lock.Unlock()
		return difference
	}
	return zone
}

func (c *ftpConn) modified(raw string) (time.Time, error) {
	_, text, _, err := c.ask("MDTM " + raw)
	if err != nil {
		return time.Time{}, err
	}
	return parseStamp(strings.TrimSpace(text))
}

func (f ftpFiles) ReadDir(name string) ([]os.FileInfo, error) {
	var entries []os.FileInfo
	err := f.pool.with(func(c *ftpConn) (err error) {
		entries, err = f.list(c, name)
		return err
	})
	if err != nil {
		return nil, err
	}
	f.pool.lock.Lock()
	for dir, listing := range f.pool.folders {
		if time.Since(listing.at) > listingTime {
			delete(f.pool.folders, dir)
		}
	}
	f.pool.folders[name] = ftpListing{time.Now(), entries}
	f.pool.lock.Unlock()
	return append([]os.FileInfo{}, entries...), nil // a hívó rendezheti
}

// changed: valami megváltozott, a megjegyzett listák nem érvényesek.
func (f ftpFiles) changed(places bool) {
	f.pool.lock.Lock()
	defer f.pool.lock.Unlock()
	clear(f.pool.folders)
	if places {
		clear(f.pool.places)
	}
}

// ------------------------------------------------------------------ Egy fájl adatai

func (f ftpFiles) Lstat(name string) (os.FileInfo, error) {
	name = path.Clean(name)
	if name == "/" {
		return ftpInfo{name: "/", mode: os.ModeDir | 0o755, time: time.Unix(0, 0)}, nil
	}
	p := f.pool
	if p.feature("MLST") && !p.flag(&p.noMLSD) {
		var found os.FileInfo
		err := p.with(func(c *ftpConn) error {
			_, _, lines, err := c.ask("MLST " + p.encode(name))
			if err != nil {
				return err
			}
			for _, line := range lines {
				if info, _, ok := factsInfo(strings.TrimLeft(line, " ")); ok {
					info.name, info.target = path.Base(name), p.decode(info.target)
					found = info
				} else if strings.Contains(strings.ToLower(line), "type=cdir") || strings.Contains(strings.ToLower(line), "type=pdir") {
					found = ftpInfo{name: path.Base(name), mode: os.ModeDir | 0o755, time: time.Unix(0, 0)}
				}
			}
			return nil
		})
		if found != nil && found.Mode().Perm() != 0o777 {
			return found, nil
		}
		if found != nil { // a ProFTPD itt a linket is fájlnak mondja, csak a listában árulja el
			if info, err := f.listed(name); err != nil || info != nil {
				return info, err
			}
			return found, nil
		}
		if err != nil && !refused(err) {
			return nil, err
		}
		var answer ftpError
		if errors.As(err, &answer) && answer.code < 500 {
			return nil, err // átmeneti hiba: nem tudjuk, létezik-e
		}
		if err != nil && !unsupported(err) {
			return nil, os.ErrNotExist
		}
	}
	if info, err := f.listed(name); err != nil || info != nil {
		return info, err
	}
	return f.probe(name)
}

// listed: egy név a mappája listájából; nil, ha nincs benne, vagy a mappa nem listázható.
func (f ftpFiles) listed(name string) (os.FileInfo, error) {
	p := f.pool
	p.lock.Lock()
	listing, cached := p.folders[path.Dir(name)]
	p.lock.Unlock()
	entries := listing.entries
	if !cached || time.Since(listing.at) > listingTime {
		var err error
		if entries, err = f.ReadDir(path.Dir(name)); err != nil && !refused(err) && !errors.As(err, new(apiError)) {
			return nil, err
		}
	}
	for _, info := range entries {
		if info.Name() == path.Base(name) {
			return info, nil
		}
	}
	return nil, nil
}

// probe: amit a lista nem mutat (rejtett fájl, nem listázható mappa), az még létezhet.
func (f ftpFiles) probe(name string) (os.FileInfo, error) {
	info := ftpInfo{name: path.Base(name), time: time.Unix(0, 0)}
	err := f.pool.with(func(c *ftpConn) error {
		if err := c.inside(f.pool.encode(name), nil); err == nil {
			info.mode = os.ModeDir | 0o755
			return nil
		} else if !refused(err) {
			return err
		}
		size, err := c.size(f.pool.encode(name))
		if err != nil {
			return err
		}
		info.mode, info.size = 0o644, size
		if stamp, err := c.modified(f.pool.encode(name)); err == nil {
			info.time = stamp
		}
		return nil
	})
	if refused(err) {
		return nil, os.ErrNotExist
	}
	if err != nil {
		return nil, err
	}
	return info, nil
}

func (c *ftpConn) size(raw string) (int64, error) {
	_, text, _, err := c.ask("SIZE " + raw)
	if err != nil {
		return 0, err
	}
	size, err := strconv.ParseInt(strings.TrimSpace(text), 10, 64)
	if err != nil {
		return 0, ftpError{550, "no size"}
	}
	return size, nil
}

// Stat: a link célja; a lista csak percre pontos idejét és a méretet a kiszolgálótól pontosítjuk.
func (f ftpFiles) Stat(name string) (os.FileInfo, error) {
	info, err := f.Lstat(name)
	if err != nil {
		return nil, err
	}
	if info.Mode()&os.ModeSymlink != 0 {
		return f.probe(name)
	}
	if details, ok := info.(ftpInfo); ok && details.rough && info.Mode().IsRegular() && f.pool.feature("MDTM") {
		err := f.pool.with(func(c *ftpConn) error {
			stamp, err := c.modified(f.pool.encode(name))
			if err == nil {
				details.time, details.rough = stamp, false
			}
			return err
		})
		if err != nil && !refused(err) && errors.As(err, new(loginError)) {
			return nil, err
		}
		return details, nil
	}
	return info, nil
}

func (f ftpFiles) follow(dir string, entries []os.FileInfo) []os.FileInfo {
	result := make([]os.FileInfo, len(entries))
	for i, info := range entries {
		result[i] = info
		if info.Mode()&os.ModeSymlink == 0 {
			continue
		}
		if target, err := f.probe(path.Join(dir, info.Name())); err == nil {
			details := target.(ftpInfo)
			if details.time.Unix() == 0 {
				details.time = info.ModTime()
			}
			result[i] = details
		}
	}
	return result
}

func (f ftpFiles) Readlink(name string) (string, error) {
	info, err := f.Lstat(name)
	if err != nil {
		return "", err
	}
	if info.Mode()&os.ModeSymlink == 0 {
		return "", fail("Not a link")
	}
	if details, ok := info.(ftpInfo); ok && details.target != "" {
		return details.target, nil
	}
	target, err := f.linkTarget(name)
	if err == nil && target == "" {
		err = fail("The server doesn't tell where the link points")
	}
	return target, err
}

// linkTarget: az MLSD nem mindenhol árulja el a linkeket, a LIST igen; üres, ha ez nem link.
func (f ftpFiles) linkTarget(name string) (string, error) {
	target := ""
	err := f.pool.with(func(c *ftpConn) error {
		return f.classicList(c, path.Dir(name), func(info ftpInfo, raw string) {
			if f.pool.decode(raw) == path.Base(name) {
				target = f.pool.decode(info.target)
			}
		})
	})
	return target, err
}

// RealPath: az FTP nem tudja feloldani a linkeket, ezért lépésenként tesszük. A "." a kezdőmappa.
func (f ftpFiles) RealPath(name string) (string, error) {
	if name == "." {
		home := ""
		err := f.pool.with(func(c *ftpConn) error {
			_, text, _, err := c.ask("PWD")
			if err != nil {
				return err
			}
			first, last := strings.Index(text, `"`), strings.LastIndex(text, `"`)
			if first < 0 || last <= first+1 {
				return fail("The server doesn't tell the home directory")
			}
			home = path.Clean("/" + strings.ReplaceAll(text[first+1:last], `""`, `"`))
			return nil
		})
		return home, err
	}
	return f.realPath(path.Clean(name), 0)
}

func (f ftpFiles) realPath(name string, depth int) (string, error) {
	if name == "/" {
		return name, nil
	}
	p := f.pool
	p.lock.Lock()
	place, known := p.places[name]
	p.lock.Unlock()
	if known {
		return place, nil
	}
	parent, err := f.realPath(path.Dir(name), depth)
	if err != nil {
		return "", err
	}
	full := path.Join(parent, path.Base(name))
	info, err := f.Lstat(full)
	if err != nil {
		return "", err
	}
	target := ""
	if info.Mode()&os.ModeSymlink != 0 {
		if target, err = f.Readlink(full); err != nil {
			return "", err
		}
	} else if details, ok := info.(ftpInfo); ok && info.Mode().IsRegular() && !details.rough {
		// Van kiszolgáló, amelyik a linket a célja adataival mutatja; mentéskor a linket nem írhatjuk felül.
		if target, err = f.linkTarget(full); err != nil && !refused(err) && !errors.As(err, new(apiError)) {
			return "", err
		}
	}
	if target != "" {
		if depth >= maxLinks {
			return "", fail("Too many links")
		}
		if !path.IsAbs(target) {
			target = path.Join(parent, target)
		}
		if full, err = f.realPath(path.Clean(target), depth+1); err != nil {
			return "", err
		}
	}
	if info.IsDir() {
		p.lock.Lock()
		if len(p.places) == 0 {
			time.AfterFunc(placeTime, func() { f.changed(true) })
		}
		p.places[name] = full
		p.lock.Unlock()
	}
	return full, nil
}

// ------------------------------------------------------------------ Módosítások

func (f ftpFiles) Mkdir(name string, perm os.FileMode) error {
	defer f.changed(false)
	if err := f.pool.do("MKD " + f.pool.encode(name)); err != nil {
		return err
	}
	_ = f.Chmod(name, perm)
	return nil
}

func (f ftpFiles) isDir(name string) (bool, error) {
	err := f.pool.with(func(c *ftpConn) error { return c.inside(f.pool.encode(name), nil) })
	if refused(err) {
		return false, nil
	}
	return err == nil, err
}

func (f ftpFiles) MkdirAll(name string) error {
	name = path.Clean(name)
	if name == "/" {
		return nil
	}
	if found, err := f.isDir(name); found || err != nil {
		return err
	}
	if err := f.MkdirAll(path.Dir(name)); err != nil {
		return err
	}
	defer f.changed(false)
	err := f.pool.do("MKD " + f.pool.encode(name))
	if refused(err) {
		if found, _ := f.isDir(name); found { // közben más már létrehozta
			return nil
		}
	}
	return err
}

func (f ftpFiles) Remove(name string) error {
	defer f.changed(true)
	raw := f.pool.encode(name)
	err := f.pool.do("DELE " + raw)
	if !refused(err) {
		return err
	}
	return f.pool.with(func(c *ftpConn) error {
		dirError := c.inside(raw, nil) // a törlendő mappában nem maradhatunk benne
		if dirError != nil {
			if refused(dirError) {
				return err // fájl, a törlés hibája az igazi
			}
			return dirError
		}
		return c.do("RMD " + raw)
	})
}

func (f ftpFiles) rename(from, to string) error {
	return f.pool.with(func(c *ftpConn) error {
		if err := c.do("RNFR " + f.pool.encode(from)); err != nil {
			return err
		}
		return c.do("RNTO " + f.pool.encode(to))
	})
}

func (f ftpFiles) Rename(from, to string) error {
	defer f.changed(true)
	err := f.rename(from, to)
	if !refused(err) {
		return err
	}
	// Meglévő célra nem mindenhol megy: a régit félretesszük, és csak siker után töröljük.
	f.changed(false)
	if info, statError := f.Lstat(to); statError != nil || info.IsDir() {
		return err
	}
	aside := path.Join(path.Dir(to), ".commander-"+randomHex(6))
	if f.rename(to, aside) != nil {
		return err
	}
	if err := f.rename(from, to); err != nil {
		_ = f.rename(aside, to)
		return err
	}
	return f.Remove(aside)
}

func (f ftpFiles) Chmod(name string, mode os.FileMode) error {
	if f.pool.flag(&f.pool.noChmod) {
		return fail("The server doesn't support this operation")
	}
	defer f.changed(false)
	err := f.pool.do("SITE CHMOD " + strconv.FormatUint(uint64(mode.Perm()), 8) + " " + f.pool.encode(name))
	if unsupported(err) {
		f.pool.set(&f.pool.noChmod)
		return fail("The server doesn't support this operation")
	}
	return err
}

func (f ftpFiles) Chtimes(name string, stamp time.Time) error {
	command := "MDTM" // régebbi kiszolgálókon (pl. vsftpd) ezzel is írható
	if f.pool.feature("MFMT") {
		command = "MFMT"
	} else if !f.pool.feature("MDTM") {
		return fail("The server doesn't support this operation")
	}
	defer f.changed(false)
	return f.pool.do(command + " " + stamp.UTC().Format("20060102150405") + " " + f.pool.encode(name))
}

func (f ftpFiles) Symlink(string, string) error {
	return fail("FTP servers can't create links")
}

func (f ftpFiles) Truncate(string, int64) error {
	return fail("The server doesn't support this operation")
}

// ------------------------------------------------------------------ Fájlok tartalma

// ftpFile: egy nyitott fájl. Az olvasás ott kezd átvitelt, ahonnan kérik; az írás csak sorban mehet.
type ftpFile struct {
	files   ftpFiles
	name    string
	writing bool
	pos     int64
	ended   bool // az olvasás a fájl végére ért
	failed  error
	conn    *ftpConn
	data    *ftpData
}

// OpenFile: az új fájl (O_EXCL) írása azonnal elindul, hogy a hiba itt kiderüljön. Az O_EXCL-t az FTP nem tudja;
// a Commander csak véletlen nevű átmeneti fájlnál kéri.
func (f ftpFiles) OpenFile(name string, flags int, _ os.FileMode) (fileHandle, error) {
	file := &ftpFile{files: f, name: name, writing: flags&(os.O_WRONLY|os.O_RDWR) != 0}
	switch {
	case !file.writing:
		return file, nil
	case flags&os.O_APPEND != 0:
		return file, file.start("APPE ", 0)
	case flags&(os.O_EXCL|os.O_TRUNC) != 0:
		return file, file.start("STOR ", 0)
	case flags&os.O_CREATE == 0: // csak azt nézik, írható-e
		info, err := f.Lstat(name)
		if err != nil {
			return nil, err
		}
		if details, ok := info.(ftpInfo); ok && (details.locked || details.mode.IsRegular() && details.mode.Perm()&0o222 == 0) {
			return nil, os.ErrPermission
		}
	}
	return file, nil
}

func (h *ftpFile) start(command string, offset int64) error {
	c, err := h.files.pool.get()
	if err != nil {
		return err
	}
	data, err := c.transfer(command+h.files.pool.encode(h.name), offset)
	if err != nil {
		h.files.pool.put(c)
		return err
	}
	h.conn, h.data = c, data
	return nil
}

// stop: a folyó átvitel vége; a complete a rendes befejezés.
func (h *ftpFile) stop(complete bool) error {
	if h.data == nil {
		return nil
	}
	var err error
	cut := h.data.cut
	pool, conn, data := h.files.pool, h.conn, h.data
	h.conn, h.data = nil, nil
	if complete {
		err = data.finish(ftpFinishTime)
		pool.put(conn)
	} else {
		go func() { // a kiszolgáló válaszára a hívónak nem kell várnia
			data.abort()
			pool.put(conn)
		}()
	}
	if h.writing {
		h.files.changed(false)
	} else if err == nil && complete && cut {
		// Szabályos TLS-lezárás nélkül csak a méretből tudjuk, hogy megvan-e az egész.
		if size, sizeError := h.size(); sizeError == nil && size != h.pos {
			return io.ErrUnexpectedEOF
		}
	}
	return err
}

func (h *ftpFile) Read(into []byte) (int, error) {
	if h.failed != nil {
		return 0, h.failed
	}
	if h.ended {
		return 0, io.EOF
	}
	if len(into) == 0 {
		return 0, nil
	}
	if h.data == nil {
		if err := h.start("RETR ", h.pos); err != nil {
			h.failed = err
			return 0, err
		}
	}
	count, err := h.data.Read(into)
	h.pos += int64(count)
	if err == io.EOF {
		if finishError := h.stop(true); finishError != nil {
			h.failed = finishError
			return count, finishError
		}
		h.ended = true
		if count > 0 {
			return count, nil
		}
		return 0, io.EOF
	}
	if err != nil {
		_ = h.stop(false)
		h.failed = err
	}
	return count, err
}

func (h *ftpFile) ReadAt(into []byte, offset int64) (int, error) {
	if _, err := h.Seek(offset, io.SeekStart); err != nil {
		return 0, err
	}
	count, err := io.ReadFull(h, into)
	if err == io.ErrUnexpectedEOF && h.ended {
		err = io.EOF
	}
	return count, err
}

func (h *ftpFile) size() (int64, error) {
	size := int64(0)
	err := h.files.pool.with(func(c *ftpConn) (err error) {
		size, err = c.size(h.files.pool.encode(h.name))
		return err
	})
	if refused(err) {
		h.files.changed(false)
		info, err := h.files.Lstat(h.name)
		if errors.Is(err, os.ErrNotExist) && h.writing {
			return 0, nil // még nincs meg: az írás hozza létre
		}
		if err != nil {
			return 0, err
		}
		return info.Size(), nil
	}
	return size, err
}

func (h *ftpFile) Seek(offset int64, whence int) (int64, error) {
	switch whence {
	case io.SeekCurrent:
		offset += h.pos
	case io.SeekEnd:
		size, err := h.size()
		if err != nil {
			return h.pos, err
		}
		offset += size
	}
	if offset != h.pos {
		if h.writing && h.data != nil {
			return h.pos, fail("The server doesn't support this operation")
		}
		_ = h.stop(false)
		h.pos, h.ended, h.failed = offset, false, nil
	}
	return h.pos, nil
}

// Write: a már elkezdett fájl (O_CREATE, O_EXCL nélkül) a végétől folytatódik; a hívó előbb a végére állt.
func (h *ftpFile) Write(from []byte) (int, error) {
	if h.failed != nil {
		return 0, h.failed
	}
	if h.data == nil {
		command := "STOR "
		if h.pos > 0 {
			command = "APPE "
		}
		if err := h.start(command, 0); err != nil {
			h.failed = err
			return 0, err
		}
	}
	count, err := h.data.Write(from)
	h.pos += int64(count)
	if err != nil {
		// A bontás oka (pl. betelt a tárhely) a vezérlőkapcsolaton jön meg.
		if reason := h.data.finish(5 * time.Second); refused(reason) {
			err = reason
		}
		_ = h.stop(false)
		h.failed = err
	}
	return count, err
}

// Stat: írásnál előbb befejezi az átvitelt, hogy a méret igaz legyen.
func (h *ftpFile) Stat() (os.FileInfo, error) {
	if h.writing {
		if err := h.stop(true); err != nil {
			h.failed = err
			return nil, err
		}
	}
	return h.files.Stat(h.name)
}

func (h *ftpFile) Close() error {
	if h.writing {
		return h.stop(true)
	}
	_ = h.stop(false)
	return nil
}

// ------------------------------------------------------------------ A többi

func (f ftpFiles) join(parts ...string) string { return path.Join(parts...) }
func (f ftpFiles) dir(name string) string      { return path.Dir(name) }
func (f ftpFiles) base(name string) string     { return path.Base(name) }
func (f ftpFiles) clean(name string) string    { return path.Clean(name) }
func (f ftpFiles) client(name string) string   { return networkPrefix + f.site + name }
func (f ftpFiles) samePath(a, b string) bool   { return path.Clean(a) == path.Clean(b) }

func (f ftpFiles) validName(name string) bool {
	return name != "" && name != "." && name != ".." && !strings.ContainsAny(name, "/\x00\r\n")
}

func (f ftpFiles) hasPathPrefix(name, folder string) bool {
	return strings.HasPrefix(path.Clean(name)+"/", strings.TrimRight(path.Clean(folder), "/")+"/") && !f.samePath(name, folder)
}

// sameDevice: az FTP nem árulja el; az átnevezés hibájából kiderül (crossDevice).
func (f ftpFiles) sameDevice(string, string) bool { return true }
func (f ftpFiles) crossDevice(err error) bool {
	return refused(err) && !errors.Is(err, os.ErrPermission)
}
func (f ftpFiles) hardLinkKey(os.FileInfo) (string, bool) { return "", false }
func (f ftpFiles) keepOwner(string, os.FileInfo)          {}
func (f ftpFiles) pseudo(name string) bool {
	return name == "/proc" || name == "/sys" || name == "/dev"
}

func (f ftpFiles) siteName() string                  { return f.site }
func (f ftpFiles) protocol() string                  { return strings.ToUpper(f.pool.target.Protocol) }
func (f ftpFiles) space(string) (total, free uint64) { return 0, 0 }
