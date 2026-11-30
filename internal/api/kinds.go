package api

import (
	"net/http"
	"strings"
)

// CategoryDef is the single source of truth for file categories; the UI gets
// it from /api/categories so colours and filters never drift from the server.
type CategoryDef struct {
	ID    string   `json:"id"`
	Label string   `json:"label"`
	Color string   `json:"color"`
	Exts  []string `json:"exts"`
}

var Categories = []CategoryDef{
	{"video", "Video", "#ff6b6b", strings.Fields("mp4 mov m4v mkv avi webm wmv flv mts m2ts 3gp mpg mpeg")},
	{"image", "Images", "#ffb347", strings.Fields("jpg jpeg png gif heic heif webp tif tiff bmp cr2 cr3 nef arw dng rw2 raf orf psd ai svg ico avif")},
	{"audio", "Audio", "#f472b6", strings.Fields("mp3 m4a aac wav flac ogg opus aiff aif caf mid")},
	{"document", "Documents", "#60a5fa", strings.Fields("pdf doc docx xls xlsx ppt pptx key pages numbers txt md rtf odt ods csv epub")},
	{"archive", "Archives & disk images", "#9b99ff", strings.Fields("zip tar gz tgz bz2 xz 7z rar zst dmg iso img pkg sparseimage sparsebundle vmdk vdi qcow2 raw")},
	{"code", "Code", "#34d399", strings.Fields("js mjs cjs ts tsx jsx py pyc go rs c h cpp hpp java kt swift rb php html css scss json yaml yml toml xml sh map wasm")},
	{"binary", "Apps & libraries", "#22d3ee", strings.Fields("dylib so a o exe dll bin node jar class car nib")},
	{"data", "Data & models", "#a3e635", strings.Fields("db sqlite sqlite3 sql parquet pack idx log gguf onnx safetensors pt pth h5 npy ldb mbox")},
	{"other", "Other", "#7b8a8d", nil},
}

var extCategory = func() map[string]string {
	m := map[string]string{}
	for _, c := range Categories {
		for _, e := range c.Exts {
			m[e] = c.ID
		}
	}
	return m
}()

func Ext(name string) string {
	i := strings.LastIndexByte(name, '.')
	if i <= 0 || i == len(name)-1 {
		return ""
	}
	return strings.ToLower(name[i+1:])
}

func Category(name string) string {
	if c, ok := extCategory[Ext(name)]; ok {
		return c
	}
	return "other"
}

func (s *Server) categories(w http.ResponseWriter, r *http.Request) {
	writeJSON(w, Categories)
}
