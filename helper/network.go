package main

// Hálózati kapcsolatok (SFTP, FTPS, FTP). A kapcsolatok listája, a megismert kiszolgálók kulcsai és a mentett jelszavak
// a network.json-ban vannak, a párosítások mellett. A jelszó a böngészőből csak ide jön, vissza soha nem megy.

import (
	"crypto/x509"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net"
	"os"
	"path"
	"path/filepath"
	"strconv"
	"strings"
	"sync"
	"time"
	"unicode"

	"github.com/pkg/sftp"
	"golang.org/x/crypto/ssh"
)

const (
	networkPrefix  = "net:"
	connectTimeout = 20 * time.Second
	keepAlive      = 30 * time.Second
)

type site struct {
	Name       string `json:"name"`
	Protocol   string `json:"protocol,omitempty"` // üres: SFTP
	Host       string `json:"host"`
	Port       int    `json:"port"`
	User       string `json:"user"`
	Key        string `json:"key,omitempty"`
	Path       string `json:"path,omitempty"`
	Password   string `json:"password,omitempty"`   // a protect() alakjában
	Passphrase string `json:"passphrase,omitempty"` // a protect() alakjában
}

func (s site) address() string {
	return net.JoinHostPort(strings.ToLower(s.Host), strconv.Itoa(s.Port))
}

// keyAddress: a HostKeys kulcsa; az FTPS-tanúsítvány külön van az SSH-kulcstól.
func (s site) keyAddress() string {
	if s.Protocol == protocolFTPS {
		return "ftps://" + s.address()
	}
	return s.address()
}

type networkSettings struct {
	Sites    []site            `json:"sites"`
	HostKeys map[string]string `json:"hostKeys"` // "gép:port" → "típus base64"; "ftps://gép:port" → "certificate ujjlenyomat"
}

// session: egy kapcsolat élő állapota. A megadott jelszót a program futásáig megjegyzi, hogy szakadás után
// magától újra tudjon csatlakozni.
type session struct {
	lock       sync.Mutex // egyszerre egy csatlakozás
	conn       io.Closer
	files      remoteFiles
	alive      func() bool
	password   string
	passphrase string
	rejected   bool // az utolsó belépés nem sikerült: magától nem próbálkozik újra
}

var (
	network     networkSettings
	networkLock sync.Mutex // a network és a sessions
	sessions    = map[string]*session{}
)

// loginError: a művelethez előbb csatlakozni kell; a Commander ilyenkor a jelszót kéri.
type loginError struct{ site string }

func (e loginError) Error() string { return "Not connected to " + e.site }

func networkPath() string { return filepath.Join(filepath.Dir(settingsPath), "network.json") }

func loadNetwork() {
	data, err := os.ReadFile(networkPath())
	if err == nil && json.Unmarshal(data, &network) != nil {
		// A sérült fájlt nem írjuk felül.
		_ = os.Rename(networkPath(), networkPath()+".damaged")
		network = networkSettings{}
		fmt.Fprintf(os.Stderr, "%s was damaged; it is kept as %s.damaged\n", networkPath(), networkPath())
	}
	if network.HostKeys == nil {
		network.HostKeys = map[string]string{}
	}
}

// saveNetwork: a networkLock alatt hívandó.
func saveNetwork() error {
	data, _ := json.MarshalIndent(network, "", "  ")
	_ = os.MkdirAll(filepath.Dir(networkPath()), 0o700)
	temporary := networkPath() + ".new"
	if err := os.WriteFile(temporary, data, 0o600); err != nil {
		return fail("Can't save the connections: " + explain(err))
	}
	if err := os.Rename(temporary, networkPath()); err != nil {
		return fail("Can't save the connections: " + explain(err))
	}
	return nil
}

func findSite(name string) (int, bool) {
	for i, candidate := range network.Sites {
		if candidate.Name == name {
			return i, true
		}
	}
	return -1, false
}

func siteExists(name string) bool {
	networkLock.Lock()
	defer networkLock.Unlock()
	_, found := findSite(name)
	return found
}

// ------------------------------------------------------------------ Útvonalak

// resolveNetwork: "net:név/útvonal"; ha nincs kapcsolat, a mentett adatokkal csatlakozik.
func resolveNetwork(value string) (filesystem, string, error) {
	name, rest, _ := strings.Cut(strings.TrimPrefix(value, networkPrefix), "/")
	if name == "" || strings.ContainsRune(value, 0) {
		return nil, "", errInvalidPath
	}
	open := openSession
	if strings.HasPrefix(name, phonePrefix) && !siteExists(name) {
		open = openPhone
	}
	files, err := open(name)
	if err != nil {
		return nil, "", err
	}
	return files, path.Clean("/" + rest), nil
}

func sessionOf(name string) (*session, site, error) {
	networkLock.Lock()
	defer networkLock.Unlock()
	index, found := findSite(name)
	if !found {
		return nil, site{}, fail("There is no network connection named " + name)
	}
	if sessions[name] == nil {
		sessions[name] = &session{}
	}
	return sessions[name], network.Sites[index], nil
}

func openSession(name string) (remoteFiles, error) {
	s, target, err := sessionOf(name)
	if err != nil {
		return nil, err
	}
	s.lock.Lock()
	defer s.lock.Unlock()
	if s.conn != nil && s.alive() {
		return s.files, nil
	}
	if s.rejected {
		return nil, loginError{name}
	}
	s.fillSaved(target)
	anonymous := target.Protocol != protocolSFTP && strings.EqualFold(target.User, "anonymous")
	if (target.Key == "" || target.Protocol != protocolSFTP) && s.password == "" && !anonymous {
		return nil, loginError{name}
	}
	if err := s.dial(target, ""); err != nil {
		var ask askError
		if errors.As(err, &ask) {
			return nil, loginError{name}
		}
		return nil, err
	}
	return s.files, nil
}

func dropSession(name string) {
	networkLock.Lock()
	s := sessions[name]
	delete(sessions, name)
	networkLock.Unlock()
	if s == nil {
		return
	}
	s.lock.Lock()
	defer s.lock.Unlock()
	if s.conn != nil {
		s.conn.Close()
	}
}

// ------------------------------------------------------------------ Csatlakozás

// askError: a felhasználónak kell válaszolnia (jelszó, jelmondat, a kiszolgáló kulcsa).
type askError struct {
	needs   string // "password", "passphrase", "hostkey"
	message string
	hostKey map[string]any
}

func (e askError) Error() string { return e.message }

func (s *session) fillSaved(target site) {
	if s.password == "" && target.Password != "" {
		s.password = unprotect(target.Password)
	}
	if s.passphrase == "" && target.Passphrase != "" {
		s.passphrase = unprotect(target.Passphrase)
	}
}

// hostKeyAlgorithms: a megismert kulcs fajtája, hogy a kiszolgáló ne egy másik fajtájú kulcsát mutassa.
func hostKeyAlgorithms(kind string) []string {
	if kind == ssh.KeyAlgoRSA {
		return []string{ssh.KeyAlgoRSASHA512, ssh.KeyAlgoRSASHA256}
	}
	return []string{kind}
}

func knownHostKey(address string) (kind, encoded string) {
	networkLock.Lock()
	defer networkLock.Unlock()
	kind, encoded, _ = strings.Cut(network.HostKeys[address], " ")
	return kind, encoded
}

func fingerprintOf(encoded string) string {
	raw, _ := base64.StdEncoding.DecodeString(encoded)
	key, err := ssh.ParsePublicKey(raw)
	if err != nil {
		return ""
	}
	return ssh.FingerprintSHA256(key)
}

// checkHostKey: az első csatlakozásnál, és ha a kulcs megváltozott, a felhasználó dönt. A jelszó csak ezután megy el.
func checkHostKey(address, accept string) ssh.HostKeyCallback {
	return func(_ string, _ net.Addr, key ssh.PublicKey) error {
		kind, encoded := knownHostKey(address)
		presented := base64.StdEncoding.EncodeToString(key.Marshal())
		if kind == key.Type() && encoded == presented {
			return nil
		}
		fingerprint := ssh.FingerprintSHA256(key)
		if accept != "" && accept == fingerprint {
			networkLock.Lock()
			defer networkLock.Unlock()
			network.HostKeys[address] = key.Type() + " " + presented
			return saveNetwork()
		}
		details := map[string]any{"fingerprint": fingerprint, "type": key.Type(), "changed": encoded != ""}
		message := "The server's key is not known yet"
		if encoded != "" {
			details["known"] = fingerprintOf(encoded)
			message = "The server's key has changed"
		}
		return askError{needs: "hostkey", message: message, hostKey: details}
	}
}

func expandHome(name string) string {
	if name == "~" || strings.HasPrefix(name, "~/") || strings.HasPrefix(name, `~\`) {
		if home, err := os.UserHomeDir(); err == nil {
			return filepath.Join(home, name[1:])
		}
	}
	return name
}

func (s *session) signer(target site) (ssh.Signer, error) {
	info, err := os.Stat(expandHome(target.Key))
	if err != nil {
		return nil, fail("Can't read the key file " + target.Key + ": " + explain(err))
	}
	if !info.Mode().IsRegular() || info.Size() > 1<<20 {
		return nil, fail(target.Key + " is not a key file")
	}
	data, err := os.ReadFile(expandHome(target.Key))
	if err != nil {
		return nil, fail("Can't read the key file " + target.Key + ": " + explain(err))
	}
	if strings.HasPrefix(string(data), "PuTTY-User-Key-File") {
		return nil, fail("This is a PuTTY key: export it from PuTTYgen as an OpenSSH key")
	}
	signer, err := ssh.ParsePrivateKey(data)
	var missing *ssh.PassphraseMissingError
	if !errors.As(err, &missing) {
		if err != nil {
			return nil, fail(target.Key + " is not a private key file")
		}
		return signer, nil
	}
	if s.passphrase == "" {
		return nil, askError{needs: "passphrase", message: "The key file is protected by a passphrase"}
	}
	signer, err = ssh.ParsePrivateKeyWithPassphrase(data, []byte(s.passphrase))
	if err != nil {
		s.passphrase = ""
		if errors.Is(err, x509.IncorrectPasswordError) {
			return nil, askError{needs: "passphrase", message: "Wrong passphrase"}
		}
		return nil, askError{needs: "passphrase", message: "Can't open the key with this passphrase"}
	}
	return signer, nil
}

// dial: a s.lock alatt hívandó.
func (s *session) dial(target site, accept string) error {
	if target.Protocol != protocolSFTP {
		return s.dialFTP(target, accept)
	}
	methods := []ssh.AuthMethod{}
	if target.Key != "" {
		signer, err := s.signer(target)
		if err != nil {
			return err
		}
		methods = append(methods, ssh.PublicKeys(signer))
	}
	if password := s.password; password != "" {
		methods = append(methods, ssh.Password(password), ssh.KeyboardInteractive(func(_, _ string, questions []string, echos []bool) ([]string, error) {
			answers := make([]string, len(questions))
			for i := range questions {
				if echos[i] { // nem jelszót kér
					return nil, errors.New("the server asks for something else than a password")
				}
				answers[i] = password
			}
			return answers, nil
		}))
	}
	config := &ssh.ClientConfig{User: target.User, Auth: methods, HostKeyCallback: checkHostKey(target.address(), accept), ClientVersion: "SSH-2.0-WebVolkovCommander"}
	if kind, _ := knownHostKey(target.address()); kind != "" {
		config.HostKeyAlgorithms = hostKeyAlgorithms(kind)
	}
	client, err := handshake(target, config)
	if err != nil && config.HostKeyAlgorithms != nil && strings.Contains(err.Error(), "no common algorithm for host key") {
		config.HostKeyAlgorithms = nil // a régi fajtájú kulcsa már nincs meg: megváltozott
		client, err = handshake(target, config)
	}
	if err != nil {
		var ask askError
		switch {
		case errors.As(err, &ask):
			return ask
		case strings.Contains(err.Error(), "unable to authenticate"):
			message := "The server asks for a password"
			if s.password != "" {
				message = "Wrong user name or password"
			} else if target.Key != "" {
				message = "The server didn't accept the key"
			}
			s.password, s.rejected = "", true
			return askError{needs: "password", message: message}
		}
		return apiError{message: "Can't connect to " + target.Host + ": " + connectProblem(err), lost: connectionLost(err)}
	}
	files, err := sftp.NewClient(client, sftp.UseConcurrentWrites(true))
	if err != nil {
		client.Close()
		return fail(target.Host + " doesn't offer SFTP")
	}
	closed := make(chan struct{})
	go func() {
		_ = client.Wait()
		close(closed)
	}()
	go keepSession(client, closed)
	s.use(client, sftpFiles{target.Name, files, &sftpAccounts{}}, func() bool {
		select {
		case <-closed:
			return false
		default:
			return true
		}
	})
	return nil
}

func (s *session) use(conn io.Closer, files remoteFiles, alive func() bool) {
	if s.conn != nil {
		s.conn.Close()
	}
	s.conn, s.files, s.alive, s.rejected = conn, files, alive, false
}

func (s *session) dialFTP(target site, accept string) error {
	pool, err := openFTP(target, s.password, accept)
	var ask askError
	var api apiError
	switch {
	case err == nil:
		s.use(pool, ftpFiles{target.Name, pool}, pool.alive)
		return nil
	case errors.As(err, &ask):
		return ask
	case errors.As(err, new(loginRefused)):
		message := "The server asks for a password"
		if s.password != "" {
			message = "Wrong user name or password"
		}
		s.password, s.rejected = "", true
		return askError{needs: "password", message: message}
	case errors.As(err, &api):
		return err
	}
	return apiError{message: "Can't connect to " + target.Host + ": " + connectProblem(err), lost: connectionLost(err)}
}

func handshake(target site, config *ssh.ClientConfig) (*ssh.Client, error) {
	raw, err := net.DialTimeout("tcp", net.JoinHostPort(target.Host, strconv.Itoa(target.Port)), connectTimeout)
	if err != nil {
		return nil, err
	}
	_ = raw.SetDeadline(time.Now().Add(connectTimeout))
	conn, channels, requests, err := ssh.NewClientConn(raw, target.address(), config)
	if err != nil {
		raw.Close()
		return nil, err
	}
	_ = raw.SetDeadline(time.Time{})
	return ssh.NewClient(conn, channels, requests), nil
}

// keepSession: életjel, hogy a tétlen kapcsolatot ne bontsák; ha nem jön válasz, lezárja.
func keepSession(client *ssh.Client, closed <-chan struct{}) {
	ticker := time.NewTicker(keepAlive)
	defer ticker.Stop()
	for {
		select {
		case <-closed:
			return
		case <-ticker.C:
		}
		answered := make(chan error, 1)
		go func() {
			_, _, err := client.SendRequest("keepalive@openssh.com", true, nil)
			answered <- err
		}()
		select {
		case <-closed:
			return
		case err := <-answered:
			if err != nil {
				client.Close()
				return
			}
		case <-time.After(keepAlive):
			client.Close()
			return
		}
	}
}

func connectProblem(err error) string {
	var dns *net.DNSError
	var timeout net.Error
	switch {
	case errors.As(err, &dns):
		return "no such server"
	case errors.As(err, &timeout) && timeout.Timeout():
		return "no answer"
	case strings.Contains(err.Error(), "refused"):
		return "nothing listens on that port"
	case strings.Contains(err.Error(), "EOF"), strings.Contains(err.Error(), "reset by peer"):
		return "the server closed the connection"
	}
	return strings.TrimPrefix(err.Error(), "ssh: handshake failed: ")
}

// ------------------------------------------------------------------ A Commander kérései

// networkAction: a kapcsolatok kezelése; found hamis, ha nem ilyen kérés.
func networkAction(q request) (result any, found bool, err error) {
	switch q.text("action") {
	case "sites":
		// A protocols nélkül válaszoló régi változat csak az SFTP-t ismeri.
		return map[string]any{"sites": listSites(), "protocols": []string{"sftp", protocolFTPS, protocolFTP}}, true, nil
	case "sitesave":
		result, err = saveSite(q)
	case "siteremove":
		result, err = removeSite(q.text("name"))
	case "connect":
		result, err = connectSite(q)
	case "phones":
		result, err = phonesAction(q)
	case "disconnect":
		dropSession(q.text("name"))
		result = map[string]bool{"disconnected": true}
	default:
		return nil, false, nil
	}
	return result, true, err
}

func listSites() []map[string]any {
	networkLock.Lock()
	defer networkLock.Unlock()
	result := []map[string]any{}
	for _, item := range network.Sites {
		s := sessions[item.Name]
		// Épp csatlakozó kapcsolatra nem várunk.
		connected := false
		if s != nil && s.lock.TryLock() {
			connected = s.conn != nil && s.alive()
			s.lock.Unlock()
		}
		result = append(result, map[string]any{
			"name": item.Name, "protocol": item.Protocol, "host": item.Host, "port": item.Port, "user": item.User, "key": item.Key, "path": item.Path,
			"saved": item.Password != "" || item.Passphrase != "", "connected": connected,
		})
	}
	return result
}

func validSiteName(name string) bool {
	return name != "" && name != "." && name != ".." && len(name) <= 60 && strings.TrimSpace(name) == name &&
		!strings.ContainsAny(name, `/\:`) && strings.IndexFunc(name, unicode.IsControl) < 0
}

// saveSite: új kapcsolat, vagy az old nevű módosítása.
func saveSite(q request) (any, error) {
	var item site
	if err := q.list(&item); err != nil {
		return nil, err
	}
	old := q.text("old")
	item.Password, item.Passphrase = "", ""
	item.Name, item.Host, item.User = strings.TrimSpace(item.Name), strings.Trim(strings.TrimSpace(item.Host), "[]"), strings.TrimSpace(item.User)
	item.Key, item.Path = strings.TrimSpace(item.Key), strings.TrimSpace(item.Path)
	if item.Name == "" {
		item.Name = strings.ReplaceAll(item.Host, ":", "-")
	}
	if item.Protocol == "sftp" {
		item.Protocol = protocolSFTP
	}
	if item.Protocol != protocolSFTP {
		item.Key = ""
	}
	switch {
	case item.Protocol != protocolSFTP && item.Protocol != protocolFTPS && item.Protocol != protocolFTP:
		return nil, fail("Unknown protocol")
	case item.Protocol == protocolFTP && item.Port == implicitPort:
		return nil, fail("Port 990 is for FTPS")
	case item.Host == "" || strings.ContainsAny(item.Host, " /\\@") || strings.IndexFunc(item.Host, unicode.IsControl) >= 0:
		return nil, fail("Type the server's name or address")
	case item.User == "" || strings.IndexFunc(item.User, unicode.IsControl) >= 0:
		return nil, fail("Type the user name")
	case item.Port < 1 || item.Port > 65535:
		return nil, fail("The port is a number from 1 to 65535")
	case !validSiteName(item.Name):
		return nil, fail(`The name can't contain / \ or : characters`)
	}

	networkLock.Lock()
	index, exists := findSite(old)
	if old != "" && !exists {
		networkLock.Unlock()
		return nil, fail("There is no network connection named " + old)
	}
	if _, taken := findSite(item.Name); taken && item.Name != old {
		networkLock.Unlock()
		return nil, fail("There is already a connection with this name")
	}
	if old == "" {
		network.Sites = append(network.Sites, item)
	} else {
		previous := network.Sites[index]
		// A mentett jelszó csak ugyanannak a gépnek és felhasználónak szól, és csak ugyanazon a protokollon.
		if q.text("forget") != "1" && previous.keyAddress() == item.keyAddress() && previous.Protocol == item.Protocol && previous.User == item.User {
			item.Password = previous.Password
			if previous.Key == item.Key {
				item.Passphrase = previous.Passphrase
			}
		}
		network.Sites[index] = item
	}
	err := saveNetwork()
	networkLock.Unlock()
	if old != "" {
		dropSession(old)
	}
	if err != nil {
		return nil, err
	}
	return map[string]string{"name": item.Name}, nil
}

func removeSite(name string) (any, error) {
	dropSession(name)
	networkLock.Lock()
	defer networkLock.Unlock()
	index, found := findSite(name)
	if !found {
		return nil, fail("There is no network connection named " + name)
	}
	address := network.Sites[index].keyAddress()
	network.Sites = append(network.Sites[:index], network.Sites[index+1:]...)
	used := false
	for _, item := range network.Sites {
		used = used || item.keyAddress() == address
	}
	if !used {
		delete(network.HostKeys, address)
	}
	return map[string]bool{"removed": true}, saveNetwork()
}

// connectSite: csatlakozás a megadott jelszóval; ha valamit kérdezni kell, a needs mondja meg, mit.
func connectSite(q request) (any, error) {
	name := q.text("name")
	s, target, err := sessionOf(name)
	if err != nil {
		return nil, err
	}
	s.lock.Lock()
	defer s.lock.Unlock()
	password, passphrase := q.text("password"), q.text("passphrase")
	if s.conn == nil || !s.alive() || password != "" || passphrase != "" {
		if !s.rejected {
			s.fillSaved(target)
		}
		if password != "" {
			s.password = password
		}
		if passphrase != "" {
			s.passphrase = passphrase
		}
		if err := s.dial(target, q.text("accept")); err != nil {
			var ask askError
			if errors.As(err, &ask) {
				return map[string]any{"needs": ask.needs, "message": ask.message, "hostKey": ask.hostKey}, nil
			}
			return nil, err
		}
	}
	if q.text("save") == "1" {
		if err := saveSecrets(name, password, passphrase); err != nil {
			return nil, err
		}
	}
	home := target.Path
	if home == "" || !strings.HasPrefix(home, "/") {
		// A kezdőmappához képest értjük; a ~ is azt jelenti.
		start, err := s.files.RealPath(".")
		if err != nil {
			start = "/"
		}
		home = path.Join(start, strings.TrimPrefix(home, "~"))
	}
	return map[string]any{"connected": true, "path": s.files.client(path.Clean(home))}, nil
}

func saveSecrets(name, password, passphrase string) error {
	networkLock.Lock()
	defer networkLock.Unlock()
	index, found := findSite(name)
	if !found {
		return nil
	}
	for _, secret := range []struct {
		value string
		into  *string
	}{{password, &network.Sites[index].Password}, {passphrase, &network.Sites[index].Passphrase}} {
		if secret.value == "" {
			continue
		}
		stored, err := protect(secret.value)
		if err != nil {
			return fail("Can't save the password: " + explain(err))
		}
		*secret.into = stored
	}
	return saveNetwork()
}

func networkInfo(files remoteFiles, name string) map[string]any {
	total, free := files.space(name)
	networkLock.Lock()
	address := files.siteName()
	if index, found := findSite(files.siteName()); found {
		address = network.Sites[index].User + "@" + network.Sites[index].Host
	}
	networkLock.Unlock()
	if phone, ok := files.(adbFiles); ok {
		address = phone.phone.describe()
	}
	return map[string]any{"device": files.protocol(), "mount": networkPrefix + files.siteName(), "total": total, "free": free,
		"memory": 0, "memoryFree": 0, "network": address}
}
