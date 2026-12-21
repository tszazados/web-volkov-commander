// A Web Volkov Commander segédprogramja: a böngésző gépének fájljait adja a Commandernek.
//
// Csak a 127.0.0.1-en figyel. Egy weboldal csak párosítás után kap hozzáférést: a program ablakában
// megjelenő kódot be kell írni a Commanderbe, ami ezután egy titkos kulccsal (tokennel) kérdez.
// Ugyanazokat a kéréseket érti, mint a szerver api.php-je, csak az útvonalak "pc:" előtagúak.
package main

import (
	"crypto/rand"
	"crypto/sha256"
	"crypto/subtle"
	"encoding/hex"
	"encoding/json"
	"errors"
	"flag"
	"fmt"
	"io"
	"log"
	"math/big"
	"net"
	"net/http"
	"os"
	"path/filepath"
	"runtime"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/pkg/sftp"
)

var version = "dev" // a kiadásnál: -ldflags "-X main.version=v1.2.3"

const defaultPort = 36715

type pairing struct {
	Origin    string    `json:"origin"`
	TokenHash string    `json:"tokenHash"`
	Created   time.Time `json:"created"`
}

type settings struct {
	Pairings []pairing `json:"pairings"`
}

// A folyamatban lévő párosítás: a kód a program ablakában jelenik meg.
type pendingPairing struct {
	origin   string
	code     string
	expires  time.Time
	attempts int
}

var (
	settingsPath string
	state        settings
	stateLock    sync.Mutex
	pending      *pendingPairing
	port         int
	wrongCodes   int       // az indulás óta; a végigpróbálgatás ellen
	lastStart    time.Time // az utolsó párosítási kérés
)

const maxWrongCodes = 10

func main() {
	flag.IntVar(&port, "port", defaultPort, "the port to listen on (127.0.0.1 only)")
	unpair := flag.Bool("unpair", false, "forget every paired browser and exit")
	showVersion := flag.Bool("version", false, "print the version and exit")
	flag.Parse()
	if *showVersion {
		fmt.Println(version)
		return
	}

	dir, err := os.UserConfigDir()
	if err != nil {
		dir = "."
	}
	settingsPath = filepath.Join(dir, "web-volkov-commander", "helper.json")
	loadSettings()
	loadNetwork()
	if *unpair {
		state.Pairings = nil
		saveSettings()
		fmt.Println("Every paired browser has been forgotten.")
		return
	}

	address := fmt.Sprintf("127.0.0.1:%d", port)
	listener, err := net.Listen("tcp", address)
	if err != nil {
		fmt.Fprintf(os.Stderr, "Can't listen on %s: %v\nIs the helper already running?\n", address, err)
		waitOnWindows()
		os.Exit(1)
	}
	fmt.Printf("Web Volkov Commander helper %s (%s/%s)\n", version, runtime.GOOS, runtime.GOARCH)
	fmt.Printf("Listening on http://%s. Keep this window open while you use the Commander.\n", address)
	if len(state.Pairings) == 0 {
		fmt.Println("No browser is paired yet: choose \"This computer\" in the Commander's drive list (Alt+F1).")
	} else {
		fmt.Printf("%d paired browser(s). To forget them: %s -unpair\n", len(state.Pairings), filepath.Base(os.Args[0]))
	}

	server := &http.Server{Handler: http.HandlerFunc(handle), ReadHeaderTimeout: 30 * time.Second}
	log.Fatal(server.Serve(listener))
}

// waitOnWindows: dupla kattintással indítva az ablak ne tűnjön el, mielőtt a hibát el lehetne olvasni.
func waitOnWindows() {
	if runtime.GOOS == "windows" {
		fmt.Println("Press Enter to close this window.")
		fmt.Scanln()
	}
}

func loadSettings() {
	data, err := os.ReadFile(settingsPath)
	if err == nil {
		_ = json.Unmarshal(data, &state)
	}
}

func saveSettings() {
	data, _ := json.MarshalIndent(state, "", "  ")
	_ = os.MkdirAll(filepath.Dir(settingsPath), 0o700)
	if err := os.WriteFile(settingsPath, data, 0o600); err != nil {
		fmt.Fprintf(os.Stderr, "Can't save %s: %v\n", settingsPath, err)
	}
}

func hashToken(token string) string {
	sum := sha256.Sum256([]byte(token))
	return hex.EncodeToString(sum[:])
}

// authorized: a kérés tokenje egy párosított böngészőé, és ugyanarról az oldalról jön.
func authorized(r *http.Request) bool {
	token, found := strings.CutPrefix(r.Header.Get("Authorization"), "Bearer ")
	if !found || token == "" {
		return false
	}
	hash := hashToken(token)
	origin := r.Header.Get("Origin")
	stateLock.Lock()
	defer stateLock.Unlock()
	for _, p := range state.Pairings {
		if subtle.ConstantTimeCompare([]byte(p.TokenHash), []byte(hash)) == 1 && (origin == "" || origin == p.Origin) {
			return true
		}
	}
	return false
}

// localHost: más névvel érkező kérés egy idegen domain trükkje lehet (DNS rebinding).
func localHost(r *http.Request) bool {
	host, hostPort, err := net.SplitHostPort(r.Host)
	if err != nil || hostPort != strconv.Itoa(port) {
		return false
	}
	return host == "127.0.0.1" || host == "localhost" || host == "::1"
}

func handle(w http.ResponseWriter, r *http.Request) {
	if !localHost(r) {
		http.Error(w, "Forbidden", http.StatusForbidden)
		return
	}
	header := w.Header()
	if origin := r.Header.Get("Origin"); origin != "" {
		header.Set("Access-Control-Allow-Origin", origin)
		header.Set("Vary", "Origin")
		header.Set("Access-Control-Expose-Headers", "X-File-Size, X-File-Time, X-File-Writable")
	}
	if r.Method == http.MethodOptions {
		header.Set("Access-Control-Allow-Methods", "GET, POST")
		header.Set("Access-Control-Allow-Headers", "Authorization, Content-Type")
		header.Set("Access-Control-Allow-Private-Network", "true")
		header.Set("Access-Control-Max-Age", "600")
		w.WriteHeader(http.StatusNoContent)
		return
	}
	header.Set("Cache-Control", "no-store")

	switch r.URL.Path {
	case "/hello":
		writeJSON(w, http.StatusOK, map[string]any{"app": "web-volkov-commander-helper", "version": version, "os": runtime.GOOS, "authorized": authorized(r)})
	case "/pair":
		handlePairing(w, r)
	case "/api":
		if !authorized(r) {
			writeJSON(w, http.StatusUnauthorized, map[string]string{"error": "This browser is not paired with the helper"})
			return
		}
		handleAPI(w, r)
	default:
		http.NotFound(w, r)
	}
}

// handlePairing: step=start kiírja a kódot az ablakba, step=confirm a helyes kódért tokent ad.
func handlePairing(w http.ResponseWriter, r *http.Request) {
	origin := r.Header.Get("Origin")
	if r.Method != http.MethodPost || origin == "" || origin == "null" {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "Pairing works only from a web page"})
		return
	}
	stateLock.Lock()
	defer stateLock.Unlock()
	if wrongCodes >= maxWrongCodes {
		writeJSON(w, http.StatusForbidden, map[string]string{"error": "Too many wrong codes; restart the helper program"})
		return
	}
	switch r.FormValue("step") {
	case "start":
		if time.Since(lastStart) < 2*time.Second {
			writeJSON(w, http.StatusTooManyRequests, map[string]string{"error": "Wait a moment and try again"})
			return
		}
		lastStart = time.Now()
		number, _ := rand.Int(rand.Reader, big.NewInt(1_000_000))
		code := fmt.Sprintf("%06d", number.Int64())
		pending = &pendingPairing{origin: origin, code: code, expires: time.Now().Add(3 * time.Minute)}
		fmt.Printf("\n%s wants to use this computer's files.\nIf that is you, type this code into the Commander:  %s %s\n\n", origin, code[:3], code[3:])
		writeJSON(w, http.StatusOK, map[string]bool{"started": true})
	case "confirm":
		code := strings.ReplaceAll(r.FormValue("code"), " ", "")
		if pending == nil || pending.origin != origin || time.Now().After(pending.expires) {
			writeJSON(w, http.StatusBadRequest, map[string]string{"error": "The code has expired; start again"})
			return
		}
		if subtle.ConstantTimeCompare([]byte(code), []byte(pending.code)) != 1 {
			pending.attempts++
			wrongCodes++
			if pending.attempts >= 3 {
				pending = nil
				writeJSON(w, http.StatusBadRequest, map[string]string{"error": "Wrong code three times; start again"})
			} else {
				writeJSON(w, http.StatusBadRequest, map[string]string{"error": "Wrong code"})
			}
			return
		}
		pending = nil
		raw := make([]byte, 32)
		_, _ = rand.Read(raw)
		token := hex.EncodeToString(raw)
		state.Pairings = append(state.Pairings, pairing{Origin: origin, TokenHash: hashToken(token), Created: time.Now()})
		saveSettings()
		fmt.Printf("%s is paired.\n", origin)
		writeJSON(w, http.StatusOK, map[string]string{"token": token})
	default:
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "Unknown step"})
	}
}

func writeJSON(w http.ResponseWriter, status int, value any) {
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(value)
}

// apiError: a felhasználónak szóló hiba; a többi hibát is így adjuk tovább, a rendszer szövegével.
type apiError struct{ message string }

func (e apiError) Error() string { return e.message }

func fail(message string) error { return apiError{message} }

// explain: a rendszer hibaüzenete röviden, mint a szerveren ("Permission denied", "File not found").
func explain(err error) string {
	var api apiError
	switch {
	case errors.As(err, &api):
		return api.message
	case errors.Is(err, os.ErrNotExist):
		return "File not found"
	case errors.Is(err, os.ErrPermission):
		return "Permission denied"
	case errors.Is(err, os.ErrExist):
		return "A file with this name already exists"
	}
	var status *sftp.StatusError
	if errors.As(err, &status) {
		switch status.FxCode() {
		case sftp.ErrSSHFxFailure:
			return "The server refused the operation"
		case sftp.ErrSSHFxOpUnsupported:
			return "The server doesn't support this operation"
		}
	}
	if errors.Is(err, sftp.ErrSSHFxConnectionLost) || (errors.Is(err, io.EOF) || errors.Is(err, net.ErrClosed)) {
		return "The network connection was lost"
	}
	var pathError *os.PathError
	if errors.As(err, &pathError) {
		return capitalize(pathError.Err.Error())
	}
	var linkError *os.LinkError
	if errors.As(err, &linkError) {
		return capitalize(linkError.Err.Error())
	}
	return capitalize(err.Error())
}

func capitalize(text string) string {
	if text == "" {
		return text
	}
	return strings.ToUpper(text[:1]) + text[1:]
}
