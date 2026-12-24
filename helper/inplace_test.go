package main

import (
	"context"
	"io"
	"net/http"
	"net/url"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"testing"
)

// A mappába nem lehet írni, a benne lévő fájlba igen: a mentés, a másolás és a feltöltés helyben írja felül.
func TestOnlyTheFileIsWritable(t *testing.T) {
	if runtime.GOOS == "windows" || os.Getuid() == 0 {
		t.Skip("needs an unprivileged Unix user")
	}
	server := startHelper(t, false)
	folder := t.TempDir()
	target, source := filepath.Join(folder, "zart", "a.txt"), filepath.Join(folder, "b.txt")
	_ = os.Mkdir(filepath.Dir(target), 0o700)
	_ = os.WriteFile(target, []byte("a régi, hosszabb tartalom"), 0o600)
	_ = os.WriteFile(source, []byte("másolt"), 0o600)
	_ = os.Chmod(filepath.Dir(target), 0o500)
	defer os.Chmod(filepath.Dir(target), 0o700)
	client := localFiles{}.client
	raw := func(params url.Values, body string) {
		t.Helper()
		request, _ := http.NewRequestWithContext(context.Background(), "POST", server.URL+"/api?"+params.Encode(), strings.NewReader(body))
		request.Header.Set("Content-Type", "application/octet-stream")
		request.Header.Set("Origin", pageOrigin)
		request.Header.Set("Authorization", "Bearer "+pageToken)
		response, err := http.DefaultClient.Do(request)
		if err != nil {
			t.Fatal(err)
		}
		defer response.Body.Close()
		if data, _ := io.ReadAll(response.Body); response.StatusCode != 200 {
			t.Fatalf("%v: %s", params, data)
		}
	}
	check := func(want string) {
		t.Helper()
		if data, _ := os.ReadFile(target); string(data) != want {
			t.Fatalf("%q, not %q", data, want)
		}
	}
	raw(url.Values{"action": {"save"}, "path": {client(target)}, "force": {"1"}}, "mentett")
	check("mentett")
	response := post(context.Background(), t, server, map[string]string{"action": "copy", "mode": "overwrite", "data": `[{"from":"` + client(source) + `","to":"` + client(target) + `"}]`})
	_, _ = io.ReadAll(response.Body)
	response.Body.Close()
	check("másolt")
	part := url.Values{"action": {"upload"}, "path": {client(target)}, "token": {"0123456789abcdef"}, "offset": {"0"}, "mode": {"overwrite"}, "last": {"0"}}
	raw(part, "első ")
	part.Set("offset", "6")
	part.Set("last", "1")
	raw(part, "második")
	check("első második")
}

func TestOlderVersion(t *testing.T) {
	for _, test := range []struct {
		a, b string
		want bool
	}{{"0.9.0", "v0.12.0", true}, {"v0.13.0", "v0.13.0", false}, {"0.13.0", "0.12.9", false}, {"", "0.1.0", false}, {"0.1.0", "dev", false}} {
		if olderVersion(test.a, test.b) != test.want {
			t.Error(test)
		}
	}
}
