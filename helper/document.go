package main

// A dokumentumok (docx, xlsx, pptx, odt, ods, odp) szövege: az F3-nak és a fájlkereséshez. Mindegyik egy zip,
// benne XML; a formázásból csak a sorok, a táblázatok és a diák határai maradnak meg.

import (
	"archive/zip"
	"bytes"
	"encoding/xml"
	"errors"
	"io"
	"math"
	"net/http"
	"path"
	"regexp"
	"sort"
	"strconv"
	"strings"
	"time"
	"unicode/utf8"
)

var textDocument = regexp.MustCompile(`(?i)\.(docx|docm|dotx|xlsx|xlsm|xltx|pptx|pptm|ppsx|odt|ott|ods|odp)$`)

const (
	documentLimit  = 256 << 20 // ekkora fájlt olvasunk egészben a memóriába
	documentParts  = 1 << 30   // ennyit bontunk ki legfeljebb: a kártékony zip se fusson a végtelenbe
	documentOutput = 64 << 20
	sampleRows     = 500 // ennyi sorból dől el, milyen szélesek egy munkalap oszlopai
	widestColumn   = 40
)

var (
	errNotDocument  = fail("Not a document, or it is damaged")
	errLongDocument = errors.New("the text is too long")
)

// textAction: F3 egy dokumentumon.
func textAction(q request) error {
	fs, name, err := q.path("path")
	if err != nil {
		return err
	}
	text, err := documentText(fs, name, q.r.Context().Err)
	if err != nil {
		return err
	}
	q.w.Header().Set("Content-Type", "application/octet-stream")
	q.w.Header().Set("X-File-Size", strconv.Itoa(len(text)))
	q.w.WriteHeader(http.StatusOK)
	_, _ = q.w.Write(text)
	return nil
}

type document struct {
	parts   map[string]*zip.File
	left    int64
	stopped func() error
	out     bytes.Buffer
}

func documentText(fs filesystem, name string, stopped func() error) ([]byte, error) {
	file, info, err := openFile(fs, name)
	if err != nil {
		return nil, err
	}
	defer file.Close()
	var source io.ReaderAt = file
	size := info.Size()
	switch fs.(type) {
	case remoteFiles:
		source = &blockReader{source: file, blocks: map[int64][]byte{}}
	case *archiveFiles: // itt csak előre lehet olvasni
		if size > documentLimit {
			return nil, fail("The document is too large")
		}
		data, err := io.ReadAll(io.LimitReader(file, documentLimit+1))
		if err != nil {
			return nil, archiveProblem(err)
		}
		source, size = bytes.NewReader(data), int64(len(data))
	}

	reader, err := zip.NewReader(source, size)
	if err != nil && !errors.Is(err, zip.ErrInsecurePath) {
		head := make([]byte, 4)
		if _, problem := source.ReadAt(head, 0); problem != nil && problem != io.EOF {
			return nil, problem
		}
		if bytes.Equal(head, []byte{0xd0, 0xcf, 0x11, 0xe0}) {
			return nil, fail("The document is protected with a password")
		}
		return nil, errNotDocument
	}
	d := &document{parts: map[string]*zip.File{}, left: documentParts, stopped: stopped}
	for _, part := range reader.File {
		d.parts[strings.TrimPrefix(part.Name, "/")] = part
	}
	err = d.read()
	if errors.Is(err, errLongDocument) {
		d.out.WriteString("\n[...]\n")
		err = nil
	}
	if problem := stopped(); problem != nil {
		return nil, problem
	}
	var syntax *xml.SyntaxError
	if errors.As(err, &syntax) || errors.Is(err, zip.ErrFormat) || errors.Is(err, zip.ErrChecksum) || errors.Is(err, zip.ErrAlgorithm) {
		err = errNotDocument
	}
	return blankLines.ReplaceAll(d.out.Bytes(), []byte("\n\n")), err
}

var blankLines = regexp.MustCompile(`\n(?:[ \t]*\n){2,}`) // a címlap üres bekezdései

func (d *document) read() error {
	if d.parts["content.xml"] != nil {
		if d.encrypted() {
			return fail("The document is protected with a password")
		}
		return d.openDocument()
	}
	links, err := d.links("")
	if err != nil {
		return err
	}
	for _, link := range links {
		if !strings.HasSuffix(link.kind, "/officeDocument") {
			continue
		}
		switch strings.Split(link.target, "/")[0] {
		case "word":
			return d.word(link.target)
		case "xl":
			return d.workbook(link.target)
		case "ppt":
			return d.presentation(link.target)
		}
	}
	return errNotDocument
}

// ------------------------------------------------------------------ Az XML bejárása

type partReader struct {
	source io.Reader
	d      *document
}

func (p partReader) Read(data []byte) (int, error) {
	if err := p.d.stopped(); err != nil {
		return 0, err
	}
	if p.d.left <= 0 {
		return 0, errLongDocument
	}
	count, err := p.source.Read(data[:min(int64(len(data)), p.d.left)])
	p.d.left -= int64(count)
	return count, err
}

// walk: egy rész elemei sorban. A névterek előtagja programonként más lehet, ezért csak az elem saját neve számít.
// Ha a start hamisat ad, az elem a tartalmával együtt kimarad. Ami nincs meg a fájlban, az üres.
func (d *document) walk(name string, start func(name string, element xml.StartElement) bool, end func(name string), text func(data []byte)) error {
	part := d.parts[name]
	if part == nil {
		return nil
	}
	file, err := part.Open()
	if err != nil {
		return err
	}
	defer file.Close()
	decoder := xml.NewDecoder(partReader{file, d})
	skipped := 0
	for {
		token, err := decoder.RawToken()
		if err == io.EOF {
			return nil
		}
		if err != nil {
			return err
		}
		switch token := token.(type) {
		case xml.StartElement:
			if skipped > 0 || !start(token.Name.Local, token) {
				skipped++
			}
		case xml.EndElement:
			if skipped > 0 {
				skipped--
			} else if end != nil {
				end(token.Name.Local)
			}
		case xml.CharData:
			if skipped == 0 && text != nil {
				text(token)
			}
		}
		if d.out.Len() > documentOutput {
			return errLongDocument
		}
	}
}

func attribute(element xml.StartElement, name string) string {
	for _, a := range element.Attr {
		if a.Name.Local == name {
			return a.Value
		}
	}
	return ""
}

type partLink struct{ id, kind, target string }

// links: egy rész hivatkozásai a többire; az üres név az egész csomagé.
func (d *document) links(name string) ([]partLink, error) {
	folder, file := path.Split(name)
	result := []partLink{}
	err := d.walk(folder+"_rels/"+file+".rels", func(_ string, element xml.StartElement) bool {
		if target := attribute(element, "Target"); target != "" && attribute(element, "TargetMode") != "External" {
			if !strings.HasPrefix(target, "/") {
				target = path.Join(folder, target)
			}
			result = append(result, partLink{attribute(element, "Id"), attribute(element, "Type"), strings.TrimPrefix(path.Clean(target), "/")})
		}
		return true
	}, nil, nil)
	return result, err
}

func targetOf(links []partLink, id string) string {
	for _, link := range links {
		if link.id == id {
			return link.target
		}
	}
	return ""
}

// heading: egy munkalap, dia vagy más rész címe.
func (d *document) heading(title string) {
	if d.out.Len() > 0 {
		d.out.WriteString("\n")
	}
	d.out.WriteString("--- " + title + " ---\n")
}

// ------------------------------------------------------------------ Folyó szöveg

// flow: bekezdések és táblázatok; a táblázat celláinak szövege a sor végéig külön gyűlik.
type flow struct {
	out    *bytes.Buffer
	rows   [][]string
	cells  []*bytes.Buffer
	bullet bool // a következő szöveg elé pont kerül
}

func (f *flow) target() *bytes.Buffer {
	if len(f.cells) > 0 {
		return f.cells[len(f.cells)-1]
	}
	return f.out
}

func (f *flow) write(text string) {
	if f.bullet && strings.TrimSpace(text) != "" {
		f.bullet = false
		f.target().WriteString("- ")
	}
	f.target().WriteString(text)
}

func (f *flow) endParagraph() {
	f.bullet = false
	f.target().WriteString("\n")
}

func (f *flow) startRow()  { f.rows = append(f.rows, nil) }
func (f *flow) startCell() { f.cells = append(f.cells, &bytes.Buffer{}) }

// pop: az utolsó cella szövege, ami ezzel el is tűnik.
func (f *flow) pop() string {
	if len(f.cells) == 0 {
		return ""
	}
	text := f.target().String()
	f.cells = f.cells[:len(f.cells)-1]
	return text
}

func (f *flow) endCell() {
	if text := strings.Trim(f.pop(), "\n"); len(f.rows) > 0 {
		f.rows[len(f.rows)-1] = append(f.rows[len(f.rows)-1], text)
	}
}

// endRow: a rövid cellák egy sorban; ha valamelyik több soros (gyakran csak a tördelés kedvéért van táblázat), egymás alatt.
func (f *flow) endRow() {
	if len(f.rows) == 0 {
		return
	}
	row := f.rows[len(f.rows)-1]
	f.rows = f.rows[:len(f.rows)-1]
	separator := " │ "
	for _, cell := range row {
		if strings.Contains(cell, "\n") {
			separator = "\n"
		}
	}
	f.target().WriteString(strings.TrimRight(strings.Join(row, separator), " ") + "\n")
}

// office: a Word és a PowerPoint szövege; az elemeik neve ugyanaz.
func (d *document) office(name string, out *bytes.Buffer) error {
	f := &flow{out: out}
	inText, inProperties := false, false
	return d.walk(name, func(name string, _ xml.StartElement) bool {
		if inProperties {
			f.bullet = f.bullet || name == "numPr"
			return true
		}
		switch name {
		case "Fallback", "moveFrom", "fld", "sectPr", "tblPr", "tblGrid": // a Fallback ugyanaz még egyszer, régi programoknak
			return false
		case "pPr":
			inProperties = true
		case "t":
			inText = true
		case "tab":
			f.write("\t")
		case "br", "cr":
			f.write("\n")
		case "noBreakHyphen":
			f.write("-")
		case "tr":
			f.startRow()
		case "tc":
			f.startCell()
		}
		return true
	}, func(name string) {
		if name == "pPr" {
			inProperties = false
		}
		if inProperties {
			return
		}
		switch name {
		case "t":
			inText = false
		case "p":
			f.endParagraph()
		case "tc":
			f.endCell()
		case "tr":
			f.endRow()
		}
	}, func(data []byte) {
		if inText {
			f.write(string(data))
		}
	})
}

func (d *document) word(name string) error {
	if err := d.office(name, &d.out); err != nil {
		return err
	}
	links, err := d.links(name)
	if err != nil {
		return err
	}
	seen := map[string]bool{"": true}
	for _, extra := range [][2]string{{"footnotes", "Footnotes"}, {"endnotes", "Endnotes"}, {"comments", "Comments"}, {"header", "Header"}, {"footer", "Footer"}} {
		for _, link := range links {
			if !strings.HasSuffix(link.kind, "/"+extra[0]) {
				continue
			}
			var text bytes.Buffer
			if err := d.office(link.target, &text); err != nil {
				return err
			}
			if content := strings.Trim(text.String(), "\n "); !seen[content] { // az első oldal fejléce gyakran ugyanaz
				seen[content] = true
				d.heading(extra[1])
				d.out.WriteString(content + "\n")
			}
		}
	}
	return nil
}

func (d *document) presentation(name string) error {
	links, err := d.links(name)
	if err != nil {
		return err
	}
	slides := []string{}
	err = d.walk(name, func(name string, element xml.StartElement) bool {
		if name == "sldId" {
			for _, a := range element.Attr {
				if a.Name.Local == "id" && a.Name.Space != "" { // az r:id, nem a sima id
					slides = append(slides, targetOf(links, a.Value))
				}
			}
		}
		return true
	}, nil, nil)
	if err != nil {
		return err
	}
	for i, slide := range slides {
		d.heading("Slide " + strconv.Itoa(i+1))
		if err := d.office(slide, &d.out); err != nil {
			return err
		}
		links, err := d.links(slide)
		if err != nil {
			return err
		}
		for _, link := range links {
			if !strings.HasSuffix(link.kind, "/notesSlide") {
				continue
			}
			var notes bytes.Buffer
			if err := d.office(link.target, &notes); err != nil {
				return err
			}
			if text := strings.Trim(notes.String(), "\n "); text != "" {
				d.out.WriteString("\nNotes: " + text + "\n")
			}
		}
	}
	return nil
}

// ------------------------------------------------------------------ Táblázatok

type sheetCell struct {
	text   string
	number bool
}

// grid: egy munkalap sorai, az első sorok alapján igazított oszlopokkal.
type grid struct {
	out     *bytes.Buffer
	sample  []map[int]sheetCell
	started bool
	columns []int
	widths  map[int]int
}

func (g *grid) row(cells map[int]sheetCell) {
	if len(cells) == 0 {
		return
	}
	if g.started {
		g.print(cells)
	} else if g.sample = append(g.sample, cells); len(g.sample) >= sampleRows {
		g.flush()
	}
}

func (g *grid) flush() {
	if g.started {
		return
	}
	g.started = true
	g.widths = map[int]int{}
	for _, cells := range g.sample {
		for column, cell := range cells {
			if _, known := g.widths[column]; !known {
				g.columns = append(g.columns, column)
			}
			g.widths[column] = max(g.widths[column], min(widestColumn, utf8.RuneCountInString(cell.text)))
		}
	}
	sort.Ints(g.columns)
	for _, cells := range g.sample {
		g.print(cells)
	}
	g.sample = nil
}

func (g *grid) print(cells map[int]sheetCell) {
	line := strings.Builder{}
	for i, column := range g.columns {
		if i > 0 {
			line.WriteString(" │ ")
		}
		cell := cells[column]
		space := strings.Repeat(" ", max(0, g.widths[column]-utf8.RuneCountInString(cell.text)))
		if cell.number {
			line.WriteString(space + cell.text)
		} else {
			line.WriteString(cell.text + space)
		}
	}
	later := []int{} // a mintában még nem volt ilyen oszlop
	for column := range cells {
		if _, known := g.widths[column]; !known {
			later = append(later, column)
		}
	}
	sort.Ints(later)
	for _, column := range later {
		line.WriteString(" │ " + cells[column].text)
	}
	g.out.WriteString(strings.TrimRight(line.String(), " │") + "\n")
}

func oneLine(text string) string { return strings.Join(strings.Fields(text), " ") }

// columnOf: a "BC12" cella oszlopa nullától számozva, vagy -1.
func columnOf(reference string) int {
	column := 0
	for _, char := range reference {
		if char < 'A' || char > 'Z' {
			break
		}
		column = column*26 + int(char-'A') + 1
		if column > 1<<14 {
			return -1
		}
	}
	return column - 1
}

// A számformátumok, amelyekre a megjelenítéshez szükség van.
const (
	formatPlain = iota
	formatPercent
	formatDate
	formatTime
	formatDateTime
)

var formatNoise = regexp.MustCompile(`"[^"]*"|\[[^\]]*\]|\\.|_.|\*.`)

// formatKind: a beépített számformátumok a számukról, a többi a leírásából ismerhető fel.
func formatKind(id int, code string) int {
	switch {
	case id == 9 || id == 10:
		return formatPercent
	case id >= 14 && id <= 17:
		return formatDate
	case (id >= 18 && id <= 21) || (id >= 45 && id <= 47):
		return formatTime
	case id == 22:
		return formatDateTime
	}
	code = strings.ToLower(formatNoise.ReplaceAllString(code, ""))
	if code == "" || code == "general" {
		return formatPlain
	}
	date, hour := strings.ContainsAny(code, "yd") || strings.Contains(code, "mmm"), strings.ContainsAny(code, "hs")
	switch {
	case date && hour:
		return formatDateTime
	case date:
		return formatDate
	case hour:
		return formatTime
	case strings.Contains(code, "%"):
		return formatPercent
	}
	return formatPlain
}

// number: egy szám olyan alakban, ahogy a táblázatkezelő mutatná (15 jegy pontosság, dátumok, százalék).
func number(value string, kind int, from1904 bool) string {
	n, err := strconv.ParseFloat(value, 64)
	if err != nil || math.IsNaN(n) || math.IsInf(n, 0) {
		return value
	}
	switch kind {
	case formatPercent:
		return plainNumber(n*100) + "%"
	case formatDate, formatTime, formatDateTime:
		if n < 0 || n > 2958466 { // a 9999. év vége
			break
		}
		start := time.Date(1899, 12, 30, 0, 0, 0, 0, time.UTC)
		if from1904 {
			start = time.Date(1904, 1, 1, 0, 0, 0, 0, time.UTC)
		} else if n < 60 && kind != formatTime { // az Excel szerint 1900 szökőév volt
			start = start.AddDate(0, 0, 1)
		}
		day, part := math.Modf(n)
		stamp := start.AddDate(0, 0, int(day)).Add(time.Duration(math.Round(part*86400)) * time.Second)
		clock := "15:04"
		if stamp.Second() != 0 {
			clock = "15:04:05"
		}
		switch {
		case kind == formatTime && day > 0: // eltelt idő, 24 óránál több is lehet
			seconds := int64(math.Round(n * 86400))
			return strconv.FormatInt(seconds/3600, 10) + stamp.Format(clock[2:])
		case kind == formatTime:
			return stamp.Format(clock)
		case kind == formatDate && stamp.Hour()+stamp.Minute()+stamp.Second() == 0:
			return stamp.Format("2006-01-02")
		}
		return stamp.Format("2006-01-02 " + clock)
	}
	return plainNumber(n)
}

func plainNumber(n float64) string {
	text := strconv.FormatFloat(n, 'g', 15, 64)
	if strings.Contains(text, "e") && math.Abs(n) < 1e15 && math.Abs(n) > 1e-9 {
		short, _ := strconv.ParseFloat(text, 64)
		text = strconv.FormatFloat(short, 'f', -1, 64)
	}
	return text
}

// strings: az xlsx közös szövegei; a cellák a sorszámukkal hivatkoznak rájuk.
func (d *document) strings(name string) ([]string, error) {
	result := []string{}
	text, inText := strings.Builder{}, false
	err := d.walk(name, func(name string, _ xml.StartElement) bool {
		inText = name == "t"
		return name != "rPh" // a japán kiejtés
	}, func(name string) {
		inText = false
		if name == "si" {
			result = append(result, oneLine(text.String()))
			text.Reset()
		}
	}, func(data []byte) {
		if inText {
			text.Write(data)
		}
	})
	return result, err
}

// styles: a cellák stílusainak számformátuma.
func (d *document) styles(name string) ([]int, error) {
	codes := map[int]string{}
	kinds, inCells := []int{}, false
	err := d.walk(name, func(name string, element xml.StartElement) bool {
		id, _ := strconv.Atoi(attribute(element, "numFmtId"))
		switch name {
		case "numFmt":
			codes[id] = attribute(element, "formatCode")
		case "cellXfs":
			inCells = true
		case "xf":
			if inCells {
				kinds = append(kinds, formatKind(id, codes[id]))
			}
		}
		return true
	}, func(name string) {
		inCells = inCells && name != "cellXfs"
	}, nil)
	return kinds, err
}

func (d *document) workbook(name string) error {
	links, err := d.links(name)
	if err != nil {
		return err
	}
	texts, kinds := []string{}, []int{}
	for _, link := range links {
		if strings.HasSuffix(link.kind, "/sharedStrings") {
			texts, err = d.strings(link.target)
		} else if strings.HasSuffix(link.kind, "/styles") {
			kinds, err = d.styles(link.target)
		}
		if err != nil {
			return err
		}
	}
	type sheet struct{ name, part string }
	sheets, from1904 := []sheet{}, false
	err = d.walk(name, func(name string, element xml.StartElement) bool {
		if name == "workbookPr" {
			value := attribute(element, "date1904")
			from1904 = value == "1" || value == "true"
		} else if name == "sheet" {
			sheets = append(sheets, sheet{attribute(element, "name"), targetOf(links, attribute(element, "id"))})
		}
		return true
	}, nil, nil)
	if err != nil {
		return err
	}

	for _, sheet := range sheets {
		d.heading(sheet.name)
		g := &grid{out: &d.out}
		var cells map[int]sheetCell
		var kind, style string
		column, collecting, value := -1, false, strings.Builder{}
		err := d.walk(sheet.part, func(name string, element xml.StartElement) bool {
			switch name {
			case "row":
				cells, column = map[int]sheetCell{}, -1
			case "c":
				kind, style = attribute(element, "t"), attribute(element, "s")
				column++
				if place := columnOf(attribute(element, "r")); place >= 0 {
					column = place
				}
				value.Reset()
			case "v", "t":
				collecting = true
			case "rPh", "f":
				return false
			}
			return true
		}, func(name string) {
			switch name {
			case "v", "t":
				collecting = false
			case "c":
				text := value.String()
				switch kind {
				case "s":
					index, err := strconv.Atoi(strings.TrimSpace(text))
					text = ""
					if err == nil && index >= 0 && index < len(texts) {
						text = texts[index]
					}
				case "b":
					text = map[bool]string{true: "TRUE", false: "FALSE"}[text == "1"]
				case "", "n":
					index, _ := strconv.Atoi(style)
					format := formatPlain
					if index >= 0 && index < len(kinds) {
						format = kinds[index]
					}
					text = number(text, format, from1904)
				}
				if text = oneLine(text); text != "" && cells != nil {
					cells[column] = sheetCell{text, kind == "" || kind == "n"}
				}
			case "row":
				g.row(cells)
				cells = nil
			}
		}, func(data []byte) {
			if collecting {
				value.Write(data)
			}
		})
		g.flush()
		if err != nil {
			return err
		}
	}
	return nil
}

// ------------------------------------------------------------------ OpenDocument

func (d *document) encrypted() bool {
	found := false
	_ = d.walk("META-INF/manifest.xml", func(name string, _ xml.StartElement) bool {
		found = found || name == "encryption-data"
		return !found
	}, nil, nil)
	return found
}

func (d *document) openDocument() error {
	f := &flow{out: &d.out}
	var sheet *grid // csak a táblázatkezelő munkalapjainál
	var cells map[int]sheetCell
	spreadsheet, column, repeat, rowRepeat, numeric := false, 0, 1, 1, false
	paragraphs, notes, tables, slides := 0, 0, 0, 0
	count := func(element xml.StartElement, name string, limit int) int {
		n, err := strconv.Atoi(attribute(element, name))
		if err != nil {
			return 1
		}
		return max(1, min(n, limit))
	}
	return d.walk("content.xml", func(name string, element xml.StartElement) bool {
		switch name {
		case "tracked-changes", "automatic-styles", "font-face-decls", "scripts", "forms":
			return false
		case "spreadsheet":
			spreadsheet = true
		case "page":
			slides++
			d.heading("Slide " + strconv.Itoa(slides))
		case "creator", "date", "creator-initials": // a megjegyzés szerzője és ideje
			return notes == 0
		case "notes":
			f.startCell()
		case "p", "h":
			paragraphs++
		case "s":
			f.write(strings.Repeat(" ", count(element, "c", 1000)))
		case "tab":
			f.write("\t")
		case "line-break":
			f.write("\n")
		case "list-item":
			f.bullet = true
		case "annotation", "note-body": // megjegyzés és lábjegyzet: a bekezdés közepén áll
			notes++
			f.startCell()
		case "table":
			if tables++; spreadsheet && tables == 1 {
				d.heading(attribute(element, "name"))
				sheet = &grid{out: &d.out}
			}
		case "table-row":
			if sheet != nil && tables == 1 {
				cells, column, rowRepeat = map[int]sheetCell{}, 0, count(element, "number-rows-repeated", 1000)
			}
			f.startRow()
		case "table-cell", "covered-table-cell":
			if tables == 1 {
				repeat = count(element, "number-columns-repeated", 1<<14)
				kind := attribute(element, "value-type")
				numeric = kind != "" && kind != "string"
			}
			f.startCell()
		}
		return true
	}, func(name string) {
		switch name {
		case "p", "h":
			paragraphs--
			f.endParagraph()
		case "annotation", "note-body":
			notes--
			if text := oneLine(f.pop()); text != "" {
				f.write(" [" + text + "]")
			}
		case "notes":
			if text := strings.Trim(f.pop(), "\n "); text != "" {
				f.write("\nNotes: " + text + "\n")
			}
		case "table-cell", "covered-table-cell":
			f.endCell()
			if sheet == nil || tables != 1 || len(f.rows) == 0 {
				return
			}
			row := f.rows[len(f.rows)-1]
			if len(row) == 0 {
				return
			}
			if text := oneLine(row[len(row)-1]); text != "" {
				for i := 0; i < min(repeat, 256); i++ {
					cells[column+i] = sheetCell{text, numeric}
				}
			}
			f.rows[len(f.rows)-1] = nil
			column += repeat
		case "table-row":
			if sheet == nil || tables != 1 {
				f.endRow()
				return
			}
			f.rows = f.rows[:max(0, len(f.rows)-1)]
			for i := 0; i < rowRepeat; i++ {
				sheet.row(cells)
			}
		case "table":
			if tables--; tables == 0 && sheet != nil {
				sheet.flush()
				sheet = nil
			}
		}
	}, func(data []byte) {
		if paragraphs > 0 {
			f.write(string(data))
		}
	})
}
