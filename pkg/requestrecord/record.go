// Package requestrecord keeps bounded, redacted diagnostic snapshots outside
// task DTOs and billing state. It never stores request headers or file bytes.
package requestrecord

import (
	"bytes"
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"fmt"
	"io"
	"mime"
	"mime/multipart"
	"net/url"
	"os"
	"path/filepath"
	"sort"
	"strings"
	"sync"
	"time"

	"github.com/MoeForge/moego/regexp"
	"github.com/QuantumNous/new-api/common"
)

type Snapshot struct {
	ContentType string            `json:"content_type"`
	Body        common.RawMessage `json:"body,omitempty"`
	Omitted     string            `json:"omitted,omitempty"`
}

type Attempt struct {
	Number    int        `json:"number"`
	ChannelID int        `json:"channel_id"`
	Body      Snapshot   `json:"body"`
	Transport *Transport `json:"transport,omitempty"`
}

type Record struct {
	RequestID string    `json:"request_id"`
	TaskID    string    `json:"task_id,omitempty"`
	CreatedAt int64     `json:"created_at"`
	ExpiresAt int64     `json:"expires_at"`
	Original  Snapshot  `json:"original"`
	Attempts  []Attempt `json:"attempts"`
	Outcome   string    `json:"outcome"`
	Limited   bool      `json:"attempts_limited,omitempty"`
}

var (
	urlPattern    = regexp.MustCompile(`(?i)https?://[^\s<>"\\]+`)
	bearerPattern = regexp.MustCompile(`(?i)\bBearer\s+[A-Za-z0-9._~+/=-]+`)
	keyPattern    = regexp.MustCompile(`\bsk-[A-Za-z0-9_-]{8,}`)
	inlinePattern = regexp.MustCompile(`(?i)data:[^\s<>"']+`)
)

// Capture parses a bounded copy. Malformed, oversized and binary content is
// explicitly omitted rather than saved as unsafe raw fragments.
func Capture(reader io.Reader, contentType string, limit int) Snapshot {
	snapshot := Snapshot{}
	if reader == nil {
		snapshot.Omitted = "empty_body"
		return snapshot
	}
	if limit < 1 {
		snapshot.Omitted = "size_limit"
		return snapshot
	}
	mediaType, params, err := mime.ParseMediaType(contentType)
	if err != nil {
		snapshot.Omitted = "unsupported_content_type"
		return snapshot
	}
	snapshot.ContentType = mediaType
	var value any
	if mediaType == "multipart/form-data" {
		value, err = captureMultipart(reader, params["boundary"], limit)
	} else if mediaType == "application/json" || strings.HasSuffix(mediaType, "+json") {
		var raw []byte
		raw, err = io.ReadAll(io.LimitReader(reader, int64(limit)+1))
		if err == nil && len(raw) > limit {
			snapshot.Omitted = "size_limit"
			return snapshot
		}
		if err == nil {
			value, err = redactJSON(raw, 0)
		}
	} else {
		snapshot.Omitted = "unsupported_content_type"
		return snapshot
	}
	if err != nil {
		snapshot.Omitted = "unreadable_or_invalid_body"
		return snapshot
	}
	body, err := common.Marshal(value)
	if err != nil || len(body) > limit {
		snapshot.Omitted = "size_limit"
		return snapshot
	}
	snapshot.Body = body
	return snapshot
}

func sensitiveKey(key string) bool {
	key = strings.ToLower(strings.NewReplacer("_", "", "-", "", ".", "", " ", "").Replace(key))
	for _, word := range []string{"authorization", "cookie", "apikey", "accesskey", "secret", "password", "credential", "signature", "token", "privatekey", "sessionid"} {
		if strings.Contains(key, word) {
			return true
		}
	}
	return key == "key" || key == "token" || key == "auth" || key == "headers" || key == "b64json" || key == "base64"
}

func redactText(value string) string {
	value = inlinePattern.ReplaceAllString(value, "[REDACTED_INLINE_DATA]")
	value = urlPattern.ReplaceAllStringFunc(value, func(raw string) string {
		parsed, err := url.Parse(raw)
		if err != nil || parsed.Host == "" {
			return "[REDACTED_URL]"
		}
		parsed.User, parsed.RawQuery, parsed.Fragment, parsed.RawFragment = nil, "", "", ""
		parsed.ForceQuery = false
		return parsed.String()
	})
	value = bearerPattern.ReplaceAllString(value, "Bearer [REDACTED]")
	return keyPattern.ReplaceAllString(value, "[REDACTED_API_KEY]")
}

func redactJSON(raw common.RawMessage, depth int) (any, error) {
	if depth > 32 {
		return nil, errors.New("diagnostic nesting limit")
	}
	raw = bytes.TrimSpace(raw)
	if len(raw) == 0 {
		return nil, errors.New("empty JSON")
	}
	switch raw[0] {
	case '{':
		var object map[string]common.RawMessage
		if err := common.Unmarshal(raw, &object); err != nil {
			return nil, err
		}
		out := make(map[string]any, len(object))
		for key, member := range object {
			if sensitiveKey(key) {
				out[redactText(key)] = "[REDACTED]"
				continue
			}
			value, err := redactJSON(member, depth+1)
			if err != nil {
				return nil, err
			}
			out[redactText(key)] = value
		}
		return out, nil
	case '[':
		var array []common.RawMessage
		if err := common.Unmarshal(raw, &array); err != nil {
			return nil, err
		}
		out := make([]any, len(array))
		for i, member := range array {
			value, err := redactJSON(member, depth+1)
			if err != nil {
				return nil, err
			}
			out[i] = value
		}
		return out, nil
	case '"':
		var value string
		if err := common.Unmarshal(raw, &value); err != nil {
			return nil, err
		}
		trimmed := strings.TrimSpace(value)
		if strings.HasPrefix(trimmed, "{") || strings.HasPrefix(trimmed, "[") {
			if nested, err := redactJSON([]byte(trimmed), depth+1); err == nil {
				encoded, err := common.Marshal(nested)
				return string(encoded), err
			}
			return "[REDACTED_UNPARSEABLE_JSON]", nil
		}
		return redactText(value), nil
	default:
		var scalar any
		if err := common.Unmarshal(raw, &scalar); err != nil {
			return nil, err
		}
		return common.RawMessage(bytes.Clone(raw)), nil
	}
}

func captureMultipart(reader io.Reader, boundary string, limit int) (any, error) {
	if boundary == "" {
		return nil, errors.New("missing boundary")
	}
	// Bound scanning as well as retained fields: skipping a large upload must
	// never add an unbounded second disk pass to the video submission.
	r := multipart.NewReader(io.LimitReader(reader, int64(limit)+1), boundary)
	fields := map[string][]any{}
	files := []map[string]any{}
	remaining := limit
	for range 128 {
		part, err := r.NextPart()
		if err == io.EOF {
			return map[string]any{"fields": fields, "files": files}, nil
		}
		if err != nil {
			return nil, err
		}
		if part.FileName() != "" {
			// Never read file bytes into a snapshot or store arbitrary MIME headers.
			files = append(files, map[string]any{"field": redactText(part.FormName()), "filename": redactText(part.FileName()), "omitted": "file_bytes"})
			if _, err = io.Copy(io.Discard, part); err != nil {
				return nil, err
			}
			continue
		}
		value, err := io.ReadAll(io.LimitReader(part, int64(remaining)+1))
		remaining -= len(value)
		if err != nil || remaining < 0 {
			return nil, errors.New("multipart field limit")
		}
		var redacted any = "[REDACTED]"
		if !sensitiveKey(part.FormName()) {
			redacted = redactText(string(value))
			if parsed, err := redactJSON(value, 0); err == nil {
				redacted = parsed
			} else if trimmed := strings.TrimSpace(string(value)); strings.HasPrefix(trimmed, "{") || strings.HasPrefix(trimmed, "[") {
				redacted = "[REDACTED_UNPARSEABLE_JSON]"
			}
		}
		name := redactText(part.FormName())
		fields[name] = append(fields[name], redacted)
	}
	return nil, errors.New("multipart part limit")
}

type Store struct {
	Directory string
	Retention time.Duration
	MaxBytes  int64
	mu        sync.Mutex
	files     map[string]storedRecord
}

type storedRecord struct {
	name      string
	size      int64
	createdAt int64
	expiresAt int64
}

func (s *Store) path(requestID string) string {
	digest := sha256.Sum256([]byte(requestID))
	return filepath.Join(s.Directory, hex.EncodeToString(digest[:])+".json")
}

func (s *Store) Save(record *Record) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	if record.RequestID == "" || s.Retention <= 0 || s.MaxBytes <= 0 {
		return errors.New("invalid request record configuration")
	}
	if record.ExpiresAt == 0 {
		record.ExpiresAt = record.CreatedAt + int64(s.Retention.Seconds())
	}
	data, err := common.Marshal(record)
	if err != nil {
		return err
	}
	if int64(len(data)) > s.MaxBytes {
		return errors.New("request record exceeds disk budget")
	}
	if err = os.MkdirAll(s.Directory, 0700); err != nil {
		return err
	}
	if err = os.Chmod(s.Directory, 0700); err != nil {
		return err
	}
	if err = s.cleanup(int64(len(data))); err != nil {
		return err
	}
	file, err := os.CreateTemp(s.Directory, ".record-")
	if err != nil {
		return err
	}
	defer os.Remove(file.Name())
	if _, err = file.Write(data); err != nil {
		file.Close()
		return err
	}
	if err = file.Sync(); err != nil {
		file.Close()
		return err
	}
	if err = file.Close(); err != nil {
		return err
	}
	createdAt := time.Unix(record.CreatedAt, 0)
	if err = os.Chtimes(file.Name(), createdAt, createdAt); err != nil {
		return err
	}
	if err = os.Rename(file.Name(), s.path(record.RequestID)); err != nil {
		return err
	}
	name := filepath.Base(s.path(record.RequestID))
	s.files[name] = storedRecord{name: name, size: int64(len(data)), createdAt: record.CreatedAt, expiresAt: record.ExpiresAt}
	return nil
}

func (s *Store) Read(requestID string) (*Record, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	file, err := os.Open(s.path(requestID))
	if err != nil {
		return nil, err
	}
	defer file.Close()
	var record Record
	if err = common.DecodeJson(io.LimitReader(file, 20<<20), &record); err != nil {
		return nil, err
	}
	if record.RequestID != requestID {
		return nil, errors.New("request record identity mismatch")
	}
	record.ExpiresAt = min(record.ExpiresAt, record.CreatedAt+int64(s.Retention.Seconds()))
	if record.ExpiresAt <= time.Now().Unix() {
		_ = file.Close()
		if err = os.Remove(s.path(requestID)); err != nil && !errors.Is(err, os.ErrNotExist) {
			return nil, err
		}
		delete(s.files, filepath.Base(s.path(requestID)))
		return nil, os.ErrNotExist
	}
	return &record, nil
}

func (s *Store) Cleanup() error {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.files = nil // Refresh the disk inventory only on explicit/periodic cleanup.
	return s.cleanup(0)
}

func (s *Store) cleanup(reserve int64) error {
	now := time.Now()
	if s.files == nil {
		entries, err := os.ReadDir(s.Directory)
		if errors.Is(err, os.ErrNotExist) {
			s.files = make(map[string]storedRecord)
			return nil
		}
		if err != nil {
			return err
		}
		files := make(map[string]storedRecord)
		for _, entry := range entries {
			if !entry.Type().IsRegular() {
				continue
			}
			name := entry.Name()
			temporary := false
			if suffix, ok := strings.CutPrefix(name, ".record-"); ok && suffix != "" {
				temporary = true
				for _, digit := range suffix {
					if digit < '0' || digit > '9' {
						temporary = false
						break
					}
				}
			}
			if !temporary {
				if len(name) != 69 || filepath.Ext(name) != ".json" {
					continue
				}
				if _, err := hex.DecodeString(strings.TrimSuffix(name, ".json")); err != nil {
					continue
				}
			}
			info, err := entry.Info()
			if err != nil {
				return err
			}
			item := storedRecord{name: name, size: info.Size(), createdAt: info.ModTime().Unix(), expiresAt: info.ModTime().Add(time.Hour).Unix()}
			if !temporary {
				file, err := os.Open(filepath.Join(s.Directory, name))
				if err != nil {
					return err
				}
				var lifetime struct {
					CreatedAt int64 `json:"created_at"`
					ExpiresAt int64 `json:"expires_at"`
				}
				err = common.DecodeJson(io.LimitReader(file, 20<<20), &lifetime)
				_ = file.Close()
				if err != nil {
					return fmt.Errorf("read request record expiry: %w", err)
				}
				item.createdAt, item.expiresAt = lifetime.CreatedAt, lifetime.ExpiresAt
			}
			files[name] = item
		}
		s.files = files
	}
	var total int64
	for name, item := range s.files {
		if min(item.expiresAt, item.createdAt+int64(s.Retention.Seconds())) <= now.Unix() {
			if err := os.Remove(filepath.Join(s.Directory, name)); err != nil && !errors.Is(err, os.ErrNotExist) {
				return err
			}
			delete(s.files, name)
			continue
		}
		total += item.size
	}
	if total+reserve <= s.MaxBytes {
		return nil
	}
	files := make([]storedRecord, 0, len(s.files))
	for _, item := range s.files {
		files = append(files, item)
	}
	sort.Slice(files, func(i, j int) bool { return files[i].createdAt < files[j].createdAt })
	for _, item := range files {
		if total+reserve <= s.MaxBytes {
			break
		}
		if err := os.Remove(filepath.Join(s.Directory, item.name)); err != nil && !errors.Is(err, os.ErrNotExist) {
			return fmt.Errorf("prune request records: %w", err)
		}
		total -= item.size
		delete(s.files, item.name)
	}
	return nil
}
