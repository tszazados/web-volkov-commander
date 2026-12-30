package main

// FTP és FTPS: egy vezérlőkapcsolat (ftpConn), és egy kiszolgálóhoz tartozó kapcsolatok gyűjteménye (ftpPool).
// Egy vezérlőkapcsolaton egyszerre csak egy átvitel mehet, ezért minden nyitott fájl sajátot kap.

import (
	"bufio"
	"crypto/sha256"
	"crypto/tls"
	"crypto/x509"
	"encoding/base64"
	"errors"
	"fmt"
	"io"
	"net"
	"os"
	"regexp"
	"strconv"
	"strings"
	"sync"
	"time"

	"golang.org/x/text/encoding/charmap"
)

const (
	protocolSFTP = "" // a régi beállításokban nincs protokoll
	protocolFTPS = "ftps"
	protocolFTP  = "ftp"
	implicitPort = 990 // itt a titkosítás az első bájttól kezdődik

	ftpAnswerTime = 60 * time.Second
	ftpFinishTime = 5 * time.Minute // egy nagy fájl lezárása a kiszolgálón sokáig tarthat
	ftpIdle       = 2 * time.Minute // ennél tovább nem tartunk nyitva tétlen kapcsolatot
	ftpProbeAfter = 10 * time.Second
	ftpWaitFree   = 15 * time.Second // ha a kiszolgáló nem enged több kapcsolatot
)

// ftpError: a kiszolgáló elutasító válasza.
type ftpError struct {
	code int
	text string
}

func (e ftpError) Error() string {
	if e.text == "" {
		return fmt.Sprintf("The server refused the operation (%d)", e.code)
	}
	return "The server says: " + e.text
}

func (e ftpError) Is(target error) bool {
	return target == os.ErrPermission && e.code >= 500 && strings.Contains(strings.ToLower(e.text), "permission denied")
}

// unsupported: a kiszolgáló nem ismeri a parancsot.
func unsupported(err error) bool {
	var answer ftpError
	return errors.As(err, &answer) && (answer.code == 500 || answer.code == 501 || answer.code == 502 || answer.code == 504)
}

func refused(err error) bool { return errors.As(err, new(ftpError)) }

// ------------------------------------------------------------------ Egy vezérlőkapcsolat

type ftpConn struct {
	pool   *ftpPool
	raw    net.Conn
	reader *bufio.Reader
	leaf   []byte // a kiszolgáló tanúsítványa; az adatkapcsolaton is ennek kell lennie
	used   time.Time
	// Az adatkapcsolat ennek a vezérlőkapcsolatnak a TLS-munkamenetét folytatja: több kiszolgáló csak így fogadja el.
	sessions tls.ClientSessionCache
	broken   bool // a válaszok sora bizonytalan: nem használható újra
}

func (c *ftpConn) close() {
	c.broken = true
	c.raw.Close()
}

// answer: egy (akár többsoros) válasz.
func (c *ftpConn) answer(wait time.Duration) (int, string, []string, error) {
	_ = c.raw.SetReadDeadline(time.Now().Add(wait))
	lines, total := []string{}, 0
	line := func() (string, error) {
		text, err := c.reader.ReadString('\n')
		total += len(text)
		if err == nil && total > 1<<20 {
			err = errors.New("the server's answer is too long")
		}
		if err != nil {
			c.broken = true
			return "", err
		}
		return strings.TrimRight(text, "\r\n"), nil
	}
	first, err := line()
	if err != nil {
		return 0, "", nil, err
	}
	code := 0
	if len(first) >= 3 {
		code, _ = strconv.Atoi(first[:3])
	}
	if code < 100 || code > 599 || (len(first) > 3 && first[3] != ' ' && first[3] != '-') {
		c.broken = true
		return 0, "", nil, fail("This is not an FTP server")
	}
	last := first
	if len(first) > 3 && first[3] == '-' {
		for {
			if last, err = line(); err != nil {
				return 0, "", nil, err
			}
			if strings.HasPrefix(last, first[:3]+" ") || last == first[:3] {
				break
			}
			lines = append(lines, last)
		}
	}
	text := ""
	if len(last) > 4 {
		text = c.pool.decode(strings.TrimSpace(last[4:]))
	}
	return code, text, lines, nil
}

func (c *ftpConn) send(command string) error {
	if strings.ContainsAny(command, "\r\n\x00") { // különben egy fájlnév parancsot csempészhetne be
		return errInvalidPath
	}
	_ = c.raw.SetWriteDeadline(time.Now().Add(ftpAnswerTime))
	if _, err := io.WriteString(c.raw, command+"\r\n"); err != nil {
		c.broken = true
		return err
	}
	return nil
}

// ask: parancs és válasz; a 4xx és az 5xx hiba.
func (c *ftpConn) ask(command string) (int, string, []string, error) {
	if err := c.send(command); err != nil {
		return 0, "", nil, err
	}
	code, text, lines, err := c.answer(ftpAnswerTime)
	if err == nil && code >= 400 {
		err = ftpError{code, text}
		if code == 421 {
			c.broken = true // a kiszolgáló bontja
		}
	}
	return code, text, lines, err
}

func (c *ftpConn) do(command string) error {
	_, _, _, err := c.ask(command)
	return err
}

// passive: a kiszolgáló által kijelölt adatkapu. A PASV címét nem hisszük el: mindig ugyanahhoz a géphez megyünk.
func (c *ftpConn) passive() (net.Conn, error) {
	port := 0
	if !c.pool.flag(&c.pool.noEPSV) {
		code, text, _, err := c.ask("EPSV")
		if err == nil && code == 229 {
			if match := regexp.MustCompile(`\(([!-~])[^)]*?\D(\d+)([!-~])\)`).FindStringSubmatch(text); match != nil {
				port, _ = strconv.Atoi(match[2])
			}
		} else if err != nil && !refused(err) {
			return nil, err
		}
		if port == 0 {
			c.pool.set(&c.pool.noEPSV)
		}
	}
	if port == 0 {
		_, text, _, err := c.ask("PASV")
		if err != nil {
			return nil, err
		}
		match := regexp.MustCompile(`\d+,\d+,\d+,\d+,(\d+),(\d+)`).FindStringSubmatch(text)
		if match == nil {
			return nil, fail("The server gave no data port")
		}
		high, _ := strconv.Atoi(match[1])
		low, _ := strconv.Atoi(match[2])
		port = high<<8 + low
	}
	if port < 1 || port > 65535 {
		return nil, fail("The server gave no data port")
	}
	host, _, _ := net.SplitHostPort(c.raw.RemoteAddr().String())
	data, err := net.DialTimeout("tcp", net.JoinHostPort(host, strconv.Itoa(port)), connectTimeout)
	if err != nil {
		return nil, fail(fmt.Sprintf("Can't open the data connection (port %d): %s", port, connectProblem(err)))
	}
	return data, nil
}

// transfer: adatkapcsolat egy parancshoz (RETR, STOR, MLSD...).
func (c *ftpConn) transfer(command string, offset int64) (*ftpData, error) {
	raw, err := c.passive()
	if err != nil {
		return nil, err
	}
	if offset > 0 {
		if err := c.do("REST " + strconv.FormatInt(offset, 10)); err != nil {
			raw.Close()
			return nil, err
		}
	}
	code, _, _, err := c.ask(command)
	if err != nil {
		raw.Close()
		return nil, err
	}
	data := &ftpData{conn: c, raw: raw, plain: raw, answered: code >= 200, sending: strings.HasPrefix(command, "STOR ") || strings.HasPrefix(command, "APPE ")}
	if c.pool.target.Protocol == protocolFTPS {
		secure := tls.Client(raw, c.pool.tlsConfig(c.sessions, func(leaf []byte, _ error) error {
			if string(leaf) != string(c.leaf) {
				return errors.New("the data connection shows another certificate")
			}
			return nil
		}))
		_ = raw.SetDeadline(time.Now().Add(connectTimeout))
		if err := secure.Handshake(); err != nil {
			data.abort()
			return nil, fail("Can't encrypt the data connection: " + err.Error())
		}
		data.raw = secure
	}
	return data, nil
}

// ftpData: egy futó átvitel.
type ftpData struct {
	conn     *ftpConn
	raw      net.Conn
	plain    net.Conn // a titkosítás alatti kapcsolat
	sending  bool
	answered bool // a záró válasz már megjött
	closed   bool
	cut      bool // a titkosított kapcsolat szabályos lezárás nélkül ért véget
}

func (d *ftpData) Read(into []byte) (int, error) {
	_ = d.raw.SetDeadline(time.Now().Add(ftpAnswerTime))
	count, err := d.raw.Read(into)
	if errors.Is(err, io.ErrUnexpectedEOF) {
		d.cut, err = true, io.EOF
	}
	return count, err
}

func (d *ftpData) Write(from []byte) (int, error) {
	written := 0
	for written < len(from) { // kisebb darabokban, hogy a lassú kapcsolat ne fusson ki az időből
		_ = d.raw.SetDeadline(time.Now().Add(ftpAnswerTime))
		count, err := d.raw.Write(from[written:min(len(from), written+64<<10)])
		written += count
		if err != nil {
			return written, err
		}
	}
	return written, nil
}

// finish: az átvitel vége; csak a kiszolgáló igazolása után kész.
func (d *ftpData) finish(wait time.Duration) error {
	if d.closed {
		return nil
	}
	d.closed = true
	defer d.raw.Close()
	if d.sending {
		// Csak a mi irányunkat zárjuk le, és közben olvasunk: ha olvasatlan adat (pl. TLS-jegy) maradna a
		// kapcsolaton, a lezárása eldobná a még úton lévő bájtokat, és a feltöltött fájl vége elveszne.
		_ = d.raw.SetDeadline(time.Now().Add(wait))
		if err := d.closeWrite(); err != nil {
			d.raw.Close()
		} else {
			go func() { _, _ = io.Copy(io.Discard, d.raw) }()
		}
	} else {
		d.raw.Close()
	}
	if !d.answered {
		code, text, _, err := d.conn.answer(wait)
		if err != nil {
			return err
		}
		if code >= 400 {
			return ftpError{code, text}
		}
	}
	return nil
}

func (d *ftpData) closeWrite() error {
	if secure, ok := d.raw.(*tls.Conn); ok {
		if err := secure.CloseWrite(); err != nil {
			return err
		}
	}
	if plain, ok := d.plain.(*net.TCPConn); ok {
		return plain.CloseWrite()
	}
	return nil
}

// abort: félbehagyott átvitel; ha a kiszolgáló nem zárja le rendesen, a vezérlőkapcsolatot is eldobjuk.
func (d *ftpData) abort() {
	if d.closed {
		return
	}
	d.closed = true
	d.raw.Close()
	if !d.answered {
		if _, _, _, err := d.conn.answer(3 * time.Second); err != nil {
			d.conn.close()
		}
	}
}

// ------------------------------------------------------------------ A kapcsolatok gyűjteménye

type ftpPool struct {
	target   site
	password string

	lock     sync.Mutex
	idle     []*ftpConn
	open     int
	closed   bool
	freed    chan struct{}
	done     chan struct{}
	features map[string]string

	noEPSV, noMLSD, noChmod, noHidden, legacy bool

	raw     map[string]string // a nem UTF-8-as nevek eredeti bájtjai
	folders map[string]ftpListing
	places  map[string]string // mappák valódi helye
	zone    time.Duration     // a LIST idejéhez adandó
	zoned   bool
}

func (p *ftpPool) flag(value *bool) bool {
	p.lock.Lock()
	defer p.lock.Unlock()
	return *value
}

func (p *ftpPool) set(value *bool) {
	p.lock.Lock()
	defer p.lock.Unlock()
	*value = true
}

func (p *ftpPool) feature(name string) bool {
	p.lock.Lock()
	defer p.lock.Unlock()
	_, found := p.features[name]
	return found
}

func certificateFingerprint(leaf []byte) string {
	sum := sha256.Sum256(leaf)
	return "SHA256:" + base64.RawStdEncoding.EncodeToString(sum[:])
}

// tlsConfig: a tanúsítványt a check bírálja el; a problem a rendszer ellenőrzésének hibája, vagy nil.
func (p *ftpPool) tlsConfig(sessions tls.ClientSessionCache, check func(leaf []byte, problem error) error) *tls.Config {
	return &tls.Config{
		ServerName:         p.target.Host,
		InsecureSkipVerify: true, // a VerifyConnection ellenőriz: a saját aláírású tanúsítványról a felhasználó dönt
		ClientSessionCache: sessions,
		VerifyConnection: func(state tls.ConnectionState) error {
			if len(state.PeerCertificates) == 0 {
				return errors.New("the server has no certificate")
			}
			others := x509.NewCertPool()
			for _, certificate := range state.PeerCertificates[1:] {
				others.AddCert(certificate)
			}
			_, problem := state.PeerCertificates[0].Verify(x509.VerifyOptions{DNSName: p.target.Host, Intermediates: others})
			return check(state.PeerCertificates[0].Raw, problem)
		},
	}
}

// checkCertificate: a rendszer szerint érvényes tanúsítvány rendben van; a többit a felhasználónak egyszer el kell fogadnia.
func checkCertificate(target site, leaf []byte, problem error, accept string) error {
	if problem == nil {
		return nil
	}
	_, known := knownHostKey(target.keyAddress())
	fingerprint := certificateFingerprint(leaf)
	if known == fingerprint {
		return nil
	}
	if accept != "" && accept == fingerprint {
		networkLock.Lock()
		defer networkLock.Unlock()
		network.HostKeys[target.keyAddress()] = "certificate " + fingerprint
		return saveNetwork()
	}
	details := map[string]any{"fingerprint": fingerprint, "type": "certificate", "changed": known != "", "reason": certificateProblem(problem)}
	message := "The server's certificate can't be verified"
	if known != "" {
		details["known"] = known
		message = "The server's certificate has changed"
	}
	return askError{needs: "hostkey", message: message, hostKey: details}
}

func certificateProblem(err error) string {
	var invalid x509.CertificateInvalidError
	switch {
	case errors.As(err, &invalid) && invalid.Reason == x509.Expired:
		return "The certificate has expired."
	case errors.As(err, new(x509.HostnameError)):
		return "The certificate is for another server name."
	case errors.As(err, new(x509.UnknownAuthorityError)):
		return "The certificate is signed by an unknown authority."
	}
	return "The certificate can't be verified."
}

// connect: új vezérlőkapcsolat, belépéssel. A jelszó csak a tanúsítvány ellenőrzése után megy el.
func (p *ftpPool) connect(accept string) (*ftpConn, error) {
	raw, err := net.DialTimeout("tcp", net.JoinHostPort(p.target.Host, strconv.Itoa(p.target.Port)), connectTimeout)
	if err != nil {
		return nil, err
	}
	c := &ftpConn{pool: p, raw: raw, reader: bufio.NewReader(raw), used: time.Now(), sessions: tls.NewLRUClientSessionCache(1)}
	ready := false
	defer func() {
		if !ready {
			raw.Close()
		}
	}()
	secure := p.target.Protocol == protocolFTPS
	encrypt := func() error {
		if c.reader.Buffered() > 0 { // a titkosítás előtt odacsempészett válasz
			return fail("The server sent something before the encryption started")
		}
		wrapped := tls.Client(raw, p.tlsConfig(c.sessions, func(leaf []byte, problem error) error {
			c.leaf = leaf
			return checkCertificate(p.target, leaf, problem, accept)
		}))
		_ = raw.SetDeadline(time.Now().Add(connectTimeout))
		if err := wrapped.Handshake(); err != nil {
			return err
		}
		_ = raw.SetDeadline(time.Time{})
		c.raw, c.reader = wrapped, bufio.NewReader(wrapped)
		return nil
	}
	if secure && p.target.Port == implicitPort {
		if err := encrypt(); err != nil {
			return nil, err
		}
	}
	code, text, _, err := c.answer(connectTimeout)
	if err == nil && code >= 400 {
		err = ftpError{code, text}
	}
	if err != nil {
		return nil, err
	}
	if secure && p.target.Port != implicitPort {
		if err := c.do("AUTH TLS"); refused(err) {
			return nil, fail("This server doesn't offer encryption (FTPS)")
		} else if err != nil {
			return nil, err
		}
		if err := encrypt(); err != nil {
			return nil, err
		}
	}
	if err := c.login(); err != nil {
		return nil, err
	}
	if secure {
		_ = c.do("PBSZ 0")
		if err := c.do("PROT P"); refused(err) {
			return nil, fail("This server doesn't encrypt the files (PROT P)")
		} else if err != nil {
			return nil, err
		}
	}
	if err := c.features(); err != nil {
		return nil, err
	}
	if err := c.do("TYPE I"); err != nil {
		return nil, err
	}
	ready = true
	return c, nil
}

// login: a rossz jelszó loginRefused; minden más (pl. túl sok kapcsolat) sima hiba.
type loginRefused struct{ ftpError }

func (c *ftpConn) login() error {
	password := c.pool.password
	if password == "" && strings.EqualFold(c.pool.target.User, "anonymous") {
		password = "anonymous@"
	}
	check := func(err error) error {
		var answer ftpError
		if errors.As(err, &answer) && answer.code == 530 && !tooMany(err) {
			return loginRefused{answer}
		}
		return err
	}
	code, _, _, err := c.ask("USER " + c.pool.encode(c.pool.target.User))
	if err != nil {
		return check(err)
	}
	if code == 331 {
		if password == "" {
			return loginRefused{ftpError{530, ""}}
		}
		if strings.ContainsAny(password, "\r\n\x00") {
			return loginRefused{ftpError{530, ""}}
		}
		if code, _, _, err = c.ask("PASS " + password); err != nil {
			return check(err)
		}
	}
	if code >= 300 {
		return fail("The server asks for something else than a password")
	}
	return nil
}

// tooMany: a kiszolgáló a kapcsolatok számát kevesli, nem a jelszót.
func tooMany(err error) bool {
	var answer ftpError
	if !errors.As(err, &answer) {
		return false
	}
	text := strings.ToLower(answer.text)
	return answer.code == 421 || strings.Contains(text, "too many") || strings.Contains(text, "maximum") || strings.Contains(text, "connection limit")
}

func (c *ftpConn) features() error {
	_, _, lines, err := c.ask("FEAT")
	if err != nil && !refused(err) {
		return err
	}
	found := map[string]string{}
	for _, line := range lines {
		name, details, _ := strings.Cut(strings.TrimSpace(line), " ")
		found[strings.ToUpper(name)] = details
	}
	c.pool.lock.Lock()
	c.pool.features = found
	c.pool.lock.Unlock()
	if _, utf := found["UTF8"]; utf {
		if err := c.do("OPTS UTF8 ON"); err != nil && !refused(err) {
			return err
		}
	}
	if _, utf := found["UTF8"]; !utf {
		// Régi windowsos kiszolgáló: a nevek a Windows kódolásában mennek.
		_, system, _, err := c.ask("SYST")
		if err != nil && !refused(err) {
			return err
		}
		if strings.Contains(strings.ToLower(system), "windows") {
			c.pool.set(&c.pool.legacy)
		}
	}
	// A jogokat több kiszolgáló csak kérésre írja a listába.
	if facts, known := found["MLST"]; known && strings.Contains(strings.ToLower(facts), "unix.mode") && !strings.Contains(strings.ToLower(facts), "unix.mode*") {
		wanted := "type;size;modify;perm;unix.mode;"
		for _, fact := range []string{"unix.owner", "unix.group", "unix.ownername", "unix.groupname", "unix.uid", "unix.gid"} {
			if strings.Contains(strings.ReplaceAll(strings.ToLower(facts), "*", "")+";", fact+";") {
				wanted += fact + ";"
			}
		}
		if err := c.do("OPTS MLST " + wanted); err != nil && !refused(err) {
			return err
		}
	}
	return nil
}

// inside: a mappába lépve dolgozik, aztán kilép: ha az aktuális mappa később eltűnik, egyes kiszolgálók bontanak.
func (c *ftpConn) inside(raw string, work func() error) error {
	if err := c.do("CWD " + raw); err != nil {
		return err
	}
	var err error
	if work != nil {
		err = work()
	}
	if c.broken {
		return err
	}
	if back := c.do("CWD /"); back != nil && !refused(back) && err == nil {
		err = back
	}
	return err
}

// get: egy szabad kapcsolat, vagy egy új. Ha a kiszolgáló nem enged többet, megvárja, hogy egy felszabaduljon.
func (p *ftpPool) get() (*ftpConn, error) {
	deadline := time.Now().Add(ftpWaitFree)
	for {
		p.lock.Lock()
		if p.closed {
			p.lock.Unlock()
			return nil, net.ErrClosed
		}
		var c *ftpConn
		if last := len(p.idle) - 1; last >= 0 {
			c, p.idle = p.idle[last], p.idle[:last]
		}
		p.lock.Unlock()
		if c != nil {
			if time.Since(c.used) < ftpProbeAfter {
				return c, nil
			}
			if err := c.do("NOOP"); err == nil || (refused(err) && !c.broken) {
				return c, nil
			}
			p.drop(c)
			continue
		}
		c, err := p.connect("")
		if err == nil {
			p.lock.Lock()
			p.open++
			closed := p.closed
			p.lock.Unlock()
			if closed {
				c.close()
				return nil, net.ErrClosed
			}
			return c, nil
		}
		p.lock.Lock()
		others := p.open
		p.lock.Unlock()
		denied := errors.As(err, new(loginRefused))
		// Ugyanezzel a jelszóval már van élő kapcsolat: az elutasítás oka a kapcsolatok száma lehet.
		crowded := others > 0 && (denied || tooMany(err))
		if !crowded || time.Now().After(deadline) {
			if (denied && others == 0) || errors.As(err, new(askError)) {
				p.close() // közben megváltozott a jelszó vagy a tanúsítvány: újra be kell lépni
				return nil, loginError{p.target.Name}
			}
			if crowded || tooMany(err) {
				return nil, fail("The server doesn't allow more connections at the same time")
			}
			if errors.As(err, new(apiError)) {
				return nil, err
			}
			return nil, fail("Can't connect to " + p.target.Host + ": " + connectProblem(err))
		}
		select {
		case <-p.freed:
		case <-time.After(time.Second):
		}
	}
}

func (p *ftpPool) drop(c *ftpConn) {
	c.close()
	p.lock.Lock()
	p.open--
	p.lock.Unlock()
}

func (p *ftpPool) put(c *ftpConn) {
	c.used = time.Now()
	p.lock.Lock()
	keep := !c.broken && !p.closed
	if keep {
		p.idle = append(p.idle, c)
	}
	p.lock.Unlock()
	if !keep {
		p.drop(c)
	}
	select {
	case p.freed <- struct{}{}:
	default:
	}
}

// with: egy vezérlőkapcsolat egy rövid műveletre.
func (p *ftpPool) with(work func(c *ftpConn) error) error {
	c, err := p.get()
	if err != nil {
		return err
	}
	defer p.put(c)
	return work(c)
}

func (p *ftpPool) do(command string) error {
	return p.with(func(c *ftpConn) error { return c.do(command) })
}

func (p *ftpPool) alive() bool {
	p.lock.Lock()
	defer p.lock.Unlock()
	return !p.closed
}

func (p *ftpPool) close() {
	p.lock.Lock()
	idle := p.idle
	if !p.closed {
		close(p.done)
	}
	p.idle, p.closed = nil, true
	p.lock.Unlock()
	for _, c := range idle {
		p.drop(c)
	}
}

// Close: a session lezárja.
func (p *ftpPool) Close() error {
	p.close()
	return nil
}

// tidy: a régóta tétlen kapcsolatokat bontja; a következő műveletnél magától nyílik új.
func (p *ftpPool) tidy() {
	ticker := time.NewTicker(ftpIdle / 4)
	defer ticker.Stop()
	for {
		select {
		case <-p.done:
			return
		case <-ticker.C:
		}
		p.lock.Lock()
		keep, old := []*ftpConn{}, []*ftpConn{}
		for _, c := range p.idle {
			if time.Since(c.used) > ftpIdle {
				old = append(old, c)
			} else {
				keep = append(keep, c)
			}
		}
		p.idle = keep
		p.lock.Unlock()
		for _, c := range old {
			_ = c.raw.SetWriteDeadline(time.Now().Add(time.Second))
			_, _ = io.WriteString(c.raw, "QUIT\r\n")
			p.drop(c)
		}
	}
}

// openFTP: az első kapcsolat; ez ellenőrzi a jelszót.
func openFTP(target site, password, accept string) (*ftpPool, error) {
	p := &ftpPool{
		target: target, password: password,
		freed: make(chan struct{}, 1), done: make(chan struct{}),
		raw: map[string]string{}, folders: map[string]ftpListing{}, places: map[string]string{},
	}
	c, err := p.connect(accept)
	if err != nil {
		return nil, err
	}
	p.open = 1
	p.put(c)
	go p.tidy()
	return p, nil
}

// ------------------------------------------------------------------ Nevek kódolása

// decode: a kiszolgáló szövege. Ami nem érvényes UTF-8, azt a régi közép-európai Windows-kódolásnak vesszük;
// az eredeti bájtokat megjegyezzük, így a név visszafelé akkor is pontos, ha mégsem az volt.
func (p *ftpPool) decode(text string) string {
	if validUTF8(text) {
		return text
	}
	runes := make([]rune, len(text))
	for i := range len(text) {
		runes[i] = charmap.Windows1250.DecodeByte(text[i])
		if runes[i] == '\uFFFD' {
			runes[i] = rune(text[i])
		}
	}
	return string(runes)
}

// decodeName: mint a decode, de a név eredeti alakját is megjegyzi.
func (p *ftpPool) decodeName(raw string) string {
	name := p.decode(raw)
	if name != raw {
		p.lock.Lock()
		p.raw[name] = raw
		p.legacy = true
		p.lock.Unlock()
	}
	return name
}

// encode: egy útvonal a kiszolgáló bájtjaival.
func (p *ftpPool) encode(name string) string {
	p.lock.Lock()
	defer p.lock.Unlock()
	if !p.legacy {
		return name
	}
	_, utf := p.features["UTF8"]
	parts := strings.Split(name, "/")
	for i, part := range parts {
		if raw, found := p.raw[part]; found {
			parts[i] = raw
		} else if !utf {
			if raw, err := charmap.Windows1250.NewEncoder().String(part); err == nil {
				parts[i] = raw
			}
		}
	}
	return strings.Join(parts, "/")
}
