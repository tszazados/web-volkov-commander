package main

import (
	"archive/zip"
	"bytes"
	"encoding/base64"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func zipOf(t *testing.T, parts map[string]string) string {
	t.Helper()
	var buffer bytes.Buffer
	writer := zip.NewWriter(&buffer)
	for name, content := range parts {
		part, err := writer.Create(name)
		must(t, err)
		_, err = part.Write([]byte(content))
		must(t, err)
	}
	must(t, writer.Close())
	return buffer.String()
}

const officeLink = `<Relationship Id="%id" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/%kind" Target="%target"/>`

func officeLinks(links ...string) string {
	text := `<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">`
	for i := 0; i+2 < len(links); i += 3 {
		text += strings.NewReplacer("%id", links[i], "%kind", links[i+1], "%target", links[i+2]).Replace(officeLink)
	}
	return text + "</Relationships>"
}

func sampleDocx(t *testing.T) string {
	return zipOf(t, map[string]string{
		"_rels/.rels":                   officeLinks("r1", "officeDocument", "word/document2.xml"),
		"word/_rels/document2.xml.rels": officeLinks("r1", "footnotes", "/word/footnotes.xml", "r2", "header", "header1.xml", "r3", "header", "header2.xml"),
		"word/footnotes.xml":            `<w:footnotes><w:footnote><w:p><w:r><w:t>lábjegyzet</w:t></w:r></w:p></w:footnote></w:footnotes>`,
		"word/header1.xml":              `<w:hdr><w:p><w:r><w:t>fejléc</w:t></w:r></w:p></w:hdr>`,
		"word/header2.xml":              `<w:hdr><w:p><w:r><w:t>fejléc</w:t></w:r></w:p></w:hdr>`,
		"word/document2.xml": `<w:document><w:body>
<w:p><w:pPr><w:tabs><w:tab w:val="left"/></w:tabs></w:pPr><w:r><w:t>Ár</w:t></w:r><w:r><w:t xml:space="preserve">víz &amp; </w:t></w:r><w:r><w:t>tűrő</w:t><w:tab/><w:t>x</w:t><w:br/><w:t>y</w:t></w:r></w:p>
<w:p><w:pPr><w:numPr><w:ilvl w:val="0"/></w:numPr></w:pPr><w:del><w:r><w:delText>törölt</w:delText></w:r></w:del><w:r><w:t>pont</w:t></w:r></w:p>
<w:p/><w:p/><w:p/><w:p/>
<w:tbl><w:tr><w:tc><w:p><w:r><w:t>a</w:t></w:r></w:p></w:tc><w:tc><w:p><w:r><w:t>b</w:t></w:r></w:p></w:tc></w:tr>
<w:tr><w:tc><w:p><w:r><w:t>c</w:t></w:r></w:p><w:p><w:r><w:t>d</w:t></w:r></w:p></w:tc><w:tc><w:p><w:r><w:t>e</w:t></w:r></w:p></w:tc></w:tr></w:tbl>
<mc:AlternateContent><mc:Choice><w:p><w:r><w:t>egyszer</w:t></w:r></w:p></mc:Choice><mc:Fallback><w:p><w:r><w:t>kétszer</w:t></w:r></w:p></mc:Fallback></mc:AlternateContent>
</w:body></w:document>`,
	})
}

func TestDocuments(t *testing.T) {
	setup(t)
	dir := t.TempDir()
	open := func(name, content string) (int, string) {
		must(t, os.WriteFile(filepath.Join(dir, name), []byte(content), 0o644))
		status, answer := ask(t, map[string]string{"action": "text", "path": toClient(filepath.Join(dir, name))}, nil)
		return status, string(answer)
	}
	for name, test := range map[string]struct{ content, want string }{
		"level.docx": {sampleDocx(t), "Árvíz & tűrő\tx\ny\n- pont\n\na │ b\nc\nd\ne\negyszer\n\n--- Footnotes ---\nlábjegyzet\n\n--- Header ---\nfejléc\n"},
		"tabla.XLSX": {zipOf(t, map[string]string{
			"_rels/.rels":                officeLinks("r1", "officeDocument", "/xl/workbook.xml"),
			"xl/_rels/workbook.xml.rels": officeLinks("r1", "worksheet", "worksheets/sheet1.xml", "r2", "worksheet", "worksheets/sheet2.xml", "r3", "sharedStrings", "sharedStrings.xml", "r4", "styles", "styles.xml"),
			"xl/workbook.xml":            `<workbook><sheets><sheet name="Második" sheetId="2" r:id="r2"/><sheet name="Első" sheetId="1" r:id="r1"/></sheets></workbook>`,
			"xl/sharedStrings.xml":       `<sst><si><t>Név</t></si><si><r><t>Kiss </t></r><r><t>Őze</t></r><rPh><t>kiejtés</t></rPh></si></sst>`,
			"xl/styles.xml":              `<styleSheet><numFmts><numFmt numFmtId="164" formatCode="yyyy\.\ mm\.\ dd\.\ hh:mm"/><numFmt numFmtId="165" formatCode="#,##0.00\ &quot;Ft/day&quot;;[Red]General"/></numFmts><cellStyleXfs><xf numFmtId="14"/></cellStyleXfs><cellXfs><xf numFmtId="0"/><xf numFmtId="14"/><xf numFmtId="164"/><xf numFmtId="165"/><xf numFmtId="10"/><xf numFmtId="46"/></cellXfs></styleSheet>`,
			"xl/worksheets/sheet1.xml": `<worksheet><sheetData><row r="1"><c r="A1" t="s"><v>0</v></c><c r="C1" t="inlineStr"><is><t>Összeg</t></is></c></row>
<row r="2"><c r="A2" t="s"><v>1</v></c><c r="C2" s="3"><f>1+2</f><v>0.30000000000000004</v></c><c r="D2" t="b"><v>1</v></c></row></sheetData></worksheet>`,
			"xl/worksheets/sheet2.xml": `<x:worksheet><x:sheetData><x:row><x:c s="1"><x:v>46381</x:v></x:c><x:c s="2"><x:v>46381.75</x:v></x:c><x:c s="4"><x:v>0.125</x:v></x:c><x:c s="5"><x:v>1.5</x:v></x:c><x:c t="s"><x:v>99</x:v></x:c><x:c t="e"><x:v>#N/A</x:v></x:c></x:row></x:sheetData></x:worksheet>`,
		}), "--- Második ---\n2026-12-25 │ 2026-12-25 18:00 │ 12.5% │ 36:00 │ #N/A\n\n--- Első ---\nNév      │ Összeg\nKiss Őze │    0.3 │ TRUE\n"},
		"dia.pptx": {zipOf(t, map[string]string{
			"_rels/.rels":                      officeLinks("r1", "officeDocument", "ppt/presentation.xml"),
			"ppt/_rels/presentation.xml.rels":  officeLinks("r1", "slide", "slides/slide1.xml", "r2", "slide", "slides/slide2.xml"),
			"ppt/presentation.xml":             `<p:presentation><p:sldIdLst><p:sldId id="256" r:id="r2"/><p:sldId id="257" r:id="r1"/></p:sldIdLst></p:presentation>`,
			"ppt/slides/slide1.xml":            `<p:sld><a:p><a:r><a:t>utolsó</a:t></a:r></a:p><a:p><a:fld><a:t>7</a:t></a:fld></a:p></p:sld>`,
			"ppt/slides/slide2.xml":            `<p:sld><a:p><a:r><a:t>első</a:t></a:r></a:p></p:sld>`,
			"ppt/slides/_rels/slide2.xml.rels": officeLinks("r1", "notesSlide", "../notesSlides/notesSlide1.xml"),
			"ppt/notesSlides/notesSlide1.xml":  `<p:notes><a:p><a:r><a:t>jegyzet</a:t></a:r></a:p></p:notes>`,
		}), "--- Slide 1 ---\nelső\n\nNotes: jegyzet\n\n--- Slide 2 ---\nutolsó\n\n"},
		"level.odt": {zipOf(t, map[string]string{"content.xml": `<office:document-content><office:automatic-styles><number:text>stílus</number:text></office:automatic-styles><office:body><office:text><text:tracked-changes><text:p>törölt</text:p></text:tracked-changes>
<text:h>Cím</text:h><text:p>a<text:s text:c="3"/>b<text:note><text:note-citation>1</text:note-citation><text:note-body><text:p>láb</text:p></text:note-body></text:note> c<office:annotation><dc:creator>X</dc:creator><text:p>megj</text:p></office:annotation></text:p><text:list><text:list-item><text:p>pont</text:p></text:list-item></text:list></office:text></office:body></office:document-content>`}),
			"Cím\na   b1 [láb] c [megj]\n- pont\n"},
		"tabla.ods": {zipOf(t, map[string]string{"content.xml": `<office:document-content><office:body><office:spreadsheet><table:table table:name="Lap"><table:table-row table:number-rows-repeated="2"><table:table-cell table:number-columns-repeated="2"/><table:table-cell office:value-type="float" table:number-columns-repeated="2"><text:p>5</text:p></table:table-cell></table:table-row><table:table-row><table:table-cell office:value-type="string"><text:p>egy</text:p><text:p>kettő</text:p></table:table-cell></table:table-row><table:table-row table:number-rows-repeated="1048000"><table:table-cell table:number-columns-repeated="16384"/></table:table-row></table:table></office:spreadsheet></office:body></office:document-content>`}),
			"--- Lap ---\n          │ 5 │ 5\n          │ 5 │ 5\negy kettő\n"},
	} {
		if status, got := open(name, test.content); status != http.StatusOK || got != test.want {
			t.Errorf("%s: %d\n%q\ninstead of\n%q", name, status, got, test.want)
		}
	}
	for name, test := range map[string]struct{ content, want string }{
		"jelszavas.docx": {"\xd0\xcf\x11\xe0\xa1\xb1\x1a\xe1" + strings.Repeat("x", 600), "password"},
		"jelszavas.odt":  {zipOf(t, map[string]string{"content.xml": "\x01\x02", "META-INF/manifest.xml": `<m:manifest><m:file-entry><m:encryption-data/></m:file-entry></m:manifest>`}), "password"},
		"szoveg.docx":    {"sima szöveg", "Not a document"},
		"ures.docx":      {"", "Not a document"},
		"zip.docx":       {zipOf(t, map[string]string{"a.txt": "a"}), "Not a document"},
		"rossz.odt":      {zipOf(t, map[string]string{"content.xml": "<a><b"}), "Not a document"},
	} {
		if status, got := open(name, test.content); status != http.StatusBadRequest || !strings.Contains(got, test.want) {
			t.Errorf("%s: %d %s", name, status, got)
		}
	}

	// A keresés a szövegben néz; ami nem dokumentum, abban a bájtok között, és egy tömörített fájlban is.
	must(t, os.WriteFile(filepath.Join(dir, "csomag.zip"), []byte(zipOf(t, map[string]string{"benne/masik.docx": sampleDocx(t)})), 0o644))
	for text, want := range map[string]string{
		"ÁRVÍZ & tűrő": "csomag.zip/benne/masik.docx level.docx",
		"kiss őze":     "tabla.XLSX",
		"sima":         "szoveg.docx",
		"w:body":       "",
	} {
		_, answer := ask(t, map[string]string{"action": "findfiles", "path": toClient(dir), "mask": "*", "text": base64.StdEncoding.EncodeToString([]byte(text)), "options": `{"archives":true}`}, nil)
		if got := foundNames(t, string(answer), toClient(dir)); got != want {
			t.Errorf("search for %q: %q instead of %q", text, got, want)
		}
	}
}

func TestMedia(t *testing.T) {
	setup(t)
	port = 36715
	dir := t.TempDir()
	film := strings.Repeat("0123456789", 1<<20)
	must(t, os.WriteFile(filepath.Join(dir, "Film.MP4"), []byte(film), 0o644))
	must(t, os.WriteFile(filepath.Join(dir, "oldal.html"), []byte("<script>"), 0o644))
	must(t, os.WriteFile(filepath.Join(dir, "a.zip"), []byte(zipOf(t, map[string]string{"dal.mp3": "x"})), 0o644))
	get := func(path, span string) *httptest.ResponseRecorder {
		request := httptest.NewRequest("GET", path, nil)
		request.Host = "127.0.0.1:36715"
		if span != "" {
			request.Header.Set("Range", span)
		}
		recorder := httptest.NewRecorder()
		handle(recorder, request)
		return recorder
	}
	address := call(t, map[string]string{"action": "media", "path": toClient(filepath.Join(dir, "Film.MP4"))})["url"].(string)
	for span, want := range map[string]string{
		"":                "200  10485760",
		"bytes=0-":        "206 bytes 0-4194303/10485760 4194304",
		"bytes=10485750-": "206 bytes 10485750-10485759/10485760 10",
		"bytes=5-6":       "206 bytes 5-6/10485760 2",
		"bytes=0-9999999": "206 bytes 0-4194303/10485760 4194304",
		"bytes=99999999-": "416 bytes */10485760 33",
	} {
		answer := get(address, span)
		got := strings.Join([]string{http.StatusText(answer.Code), answer.Header().Get("Content-Range")}, " ")
		got = strings.Replace(got, http.StatusText(answer.Code), map[int]string{200: "200", 206: "206", 416: "416"}[answer.Code], 1)
		if length := answer.Header().Get("Content-Length"); length != "" && answer.Code != 416 {
			got += " " + length
		} else {
			got += " 33"
		}
		if got != want {
			t.Errorf("%q: %q instead of %q", span, got, want)
		}
	}
	if answer := get(address, "bytes=5-6"); answer.Body.String() != "56" || answer.Header().Get("Content-Type") != "video/mp4" || answer.Header().Get("X-Content-Type-Options") != "nosniff" {
		t.Errorf("wrong piece: %q %v", answer.Body, answer.Header())
	}
	if answer := get(address[:len(address)-1], ""); answer.Code != http.StatusNotFound {
		t.Errorf("a wrong ticket works: %d", answer.Code)
	}
	if status, answer := ask(t, map[string]string{"action": "media", "path": toClient(filepath.Join(dir, "oldal.html"))}, nil); status != http.StatusBadRequest {
		t.Errorf("a page as a film: %s", answer)
	}
	if got := call(t, map[string]string{"action": "media", "path": toClient(filepath.Join(dir, "a.zip")) + "/dal.mp3"})["url"]; got != "" {
		t.Errorf("in an archive: %v", got)
	}
	for range mediaTicket { // a régi címek lejárnak
		call(t, map[string]string{"action": "media", "path": toClient(filepath.Join(dir, "Film.MP4"))})
	}
	if answer := get(address, ""); answer.Code != http.StatusNotFound {
		t.Errorf("the ticket lives forever: %d", answer.Code)
	}
}
