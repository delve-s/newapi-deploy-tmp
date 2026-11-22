package service

import (
	"mime"
	"regexp"
	"strings"

	"golang.org/x/text/encoding/ianaindex"
)

// Recognize common RFC 6381 forms rather than accepting arbitrary prose after
// a codec prefix. Unsupported optional codecs are omitted, not a media error.
var publicMediaCodecPattern = regexp.MustCompile(`(?i)^(?:` +
	`(?:avc1|avc3)\.(?:[0-9a-f]{6}|[0-9]{1,3}\.[0-9]{1,3})|` +
	`(?:hvc1|hev1)\.[abc]?[0-9]{1,2}\.[0-9a-f]{1,8}\.[lh][0-9]{1,3}(?:\.[0-9a-f]{1,2}){0,6}|` +
	`av01\.[0-2]\.[0-9]{2}[mh]\.(?:08|10|12)(?:\.[01]\.[01]{2}[0-3]\.[0-9]{2}\.[0-9]{2}\.[0-9]{2}\.[01])?|` +
	`vp09\.[0-3][0-9]\.[0-9]{2}\.(?:08|10|12)(?:\.[0-9]{2}\.[0-9]{2}\.[0-9]{2}\.[0-9]{2}\.[01]{2})?|` +
	`mp4a\.[0-9a-f]{2}(?:\.[0-9]{1,2})?|` +
	`(?:dvhe|dvh1)\.[0-9]{2}\.[0-9]{2}|` +
	`vp8|vp9|opus|vorbis|theora|flac|ac-3|ec-3|stpp|wvtt)$`)

// PublicMediaType keeps media decoding parameters, excluding filenames and
// arbitrary provider metadata. Broken optional parameters must not block bytes.
func PublicMediaType(raw string) string {
	if raw == "" {
		return ""
	}
	base, _, _ := strings.Cut(raw, ";")
	mediaType, _, err := mime.ParseMediaType(strings.TrimSpace(base))
	if err != nil || !strings.Contains(mediaType, "/") {
		return "application/octet-stream"
	}
	_, params, err := mime.ParseMediaType(raw)
	if err != nil {
		return mediaType
	}
	public := make(map[string]string)
	if charset := params["charset"]; charset != "" {
		if encoding, err := ianaindex.MIME.Encoding(charset); err == nil && encoding != nil {
			if name, err := ianaindex.MIME.Name(encoding); err == nil {
				public["charset"] = strings.ToLower(name)
			}
		}
	}
	if codecs := params["codecs"]; codecs != "" && len(codecs) <= 256 {
		valid := true
		for codec := range strings.SplitSeq(codecs, ",") {
			if !publicMediaCodecPattern.MatchString(strings.TrimSpace(codec)) {
				valid = false
				break
			}
		}
		if valid {
			public["codecs"] = codecs
		}
	}
	// Multipart byte ranges require the exact boundary to decode the body.
	// Like task/action IDs, this is an opaque protocol value, not a URL.
	if mediaType == "multipart/byteranges" && params["boundary"] != "" {
		public["boundary"] = params["boundary"]
	}
	return mime.FormatMediaType(mediaType, public)
}
