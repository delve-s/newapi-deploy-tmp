package requestrecord

import (
	"bytes"
	"io"
	"mime/multipart"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/QuantumNous/new-api/common"
	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

func TestSnapshotProtectsCredentialsAndPreservesReferenceFields(t *testing.T) {
	raw := []byte(`{"model":"video","seconds":12,"images":["https://user:pass@files.example/a.jpg?sig=private&expires=123#secret"],"metadata":{"api_key":"key-canary","Authorization":"Bearer auth-canary","nested":"{\"secret\":\"nested-canary\"}"},"prompt":"use https://files.example/b.jpg?token=prompt-canary and Bearer bearer-canary","image":"data:image/png;base64,binary-canary"}`)
	snapshot := Capture(bytes.NewReader(raw), "application/json", 256<<10)
	require.Empty(t, snapshot.Omitted)
	encoded := string(snapshot.Body)
	for _, secret := range []string{"user:pass", "sig=", "key-canary", "auth-canary", "nested-canary", "prompt-canary", "bearer-canary", "binary-canary"} {
		assert.NotContains(t, encoded, secret)
	}
	assert.Contains(t, encoded, `"seconds":12`)
	assert.Contains(t, encoded, "https://files.example/a.jpg")
	assert.Contains(t, encoded, `"images"`)
}

func TestSnapshotRedactsTokenVariantsAndUnsafeNestedJSON(t *testing.T) {
	nested := strings.Repeat(`{"nested":`, 35) + `{"api_key":"deep-canary"}` + strings.Repeat(`}`, 35)
	raw, err := common.Marshal(map[string]any{"metadata": nested, "access_key": "access-canary", "auth_token": "auth-canary", "session_id": "session-canary"})
	require.NoError(t, err)
	snapshot := Capture(bytes.NewReader(raw), "application/json", 256<<10)
	require.Empty(t, snapshot.Omitted)
	assert.NotContains(t, string(snapshot.Body), "canary")
}

func TestMultipartSnapshotBoundsTotalScan(t *testing.T) {
	var body bytes.Buffer
	w := multipart.NewWriter(&body)
	part, err := w.CreateFormFile("reference", "large.mp4")
	require.NoError(t, err)
	_, err = io.WriteString(part, strings.Repeat("x", 2<<20))
	require.NoError(t, err)
	require.NoError(t, w.Close())
	reader := bytes.NewReader(body.Bytes())
	snapshot := Capture(reader, w.FormDataContentType(), 16<<10)
	assert.NotEmpty(t, snapshot.Omitted)
	assert.Empty(t, snapshot.Body)
	assert.LessOrEqual(t, int64(len(body.Bytes())-reader.Len()), int64(16<<10)+1)
}

func TestStoreHonorsOriginalExpiryAndCleansAbandonedTemporaryFiles(t *testing.T) {
	dir := t.TempDir()
	old := time.Now().Add(-8 * 24 * time.Hour)
	record := Record{RequestID: "old-record", CreatedAt: old.Unix(), ExpiresAt: old.Add(7 * 24 * time.Hour).Unix()}
	data, err := common.Marshal(record)
	require.NoError(t, err)
	store := Store{Directory: dir, Retention: 30 * 24 * time.Hour, MaxBytes: 4096}
	require.NoError(t, os.WriteFile(store.path(record.RequestID), data, 0600))
	temp := filepath.Join(dir, ".record-123456")
	require.NoError(t, os.WriteFile(temp, []byte("redacted diagnostic"), 0600))
	require.NoError(t, os.Chtimes(temp, old, old))
	unrelated := filepath.Join(dir, ".record-do-not-delete")
	require.NoError(t, os.WriteFile(unrelated, []byte("unrelated"), 0600))
	require.NoError(t, store.Cleanup())
	_, err = os.Stat(store.path(record.RequestID))
	assert.ErrorIs(t, err, os.ErrNotExist)
	_, err = os.Stat(temp)
	assert.ErrorIs(t, err, os.ErrNotExist)
	_, err = os.Stat(unrelated)
	assert.NoError(t, err)
}

func TestSnapshotNeverStoresRawMalformedOversizeOrBinaryBody(t *testing.T) {
	for _, tc := range []struct {
		name, body, contentType string
		limit                   int
	}{
		{"malformed", `{"secret":"canary"`, "application/json", 1024},
		{"oversize", strings.Repeat("canary", 100), "application/json", 32},
		{"binary", "canary", "application/octet-stream", 1024},
	} {
		t.Run(tc.name, func(t *testing.T) {
			snapshot := Capture(strings.NewReader(tc.body), tc.contentType, tc.limit)
			assert.NotEmpty(t, snapshot.Omitted)
			assert.Empty(t, snapshot.Body)
		})
	}
}

func TestMultipartSnapshotStoresFieldsAndFileMetadataOnly(t *testing.T) {
	var body bytes.Buffer
	w := multipart.NewWriter(&body)
	require.NoError(t, w.WriteField("images", `["https://files.example/a.jpg?sig=canary"]`))
	require.NoError(t, w.WriteField("api-key", "key-canary"))
	require.NoError(t, w.WriteField("metadata", `{"api_key":"credential-canary"`))
	part, err := w.CreateFormFile("input_reference", "photo.png")
	require.NoError(t, err)
	_, err = io.WriteString(part, "binary-canary")
	require.NoError(t, err)
	require.NoError(t, w.Close())
	snapshot := Capture(&body, w.FormDataContentType(), 256<<10)
	require.Empty(t, snapshot.Omitted)
	assert.Contains(t, string(snapshot.Body), "photo.png")
	assert.NotContains(t, string(snapshot.Body), "canary")
}

func TestStorePrivatePersistenceExpiryAndBudget(t *testing.T) {
	dir := t.TempDir()
	require.NoError(t, os.WriteFile(filepath.Join(dir, "unrelated.json"), []byte("must survive cleanup"), 0600))
	store := Store{Directory: dir, Retention: 7 * 24 * time.Hour, MaxBytes: 1024}
	now := time.Now().Truncate(time.Second)
	record := Record{RequestID: "request-one", TaskID: "task-one", CreatedAt: now.Unix(), Original: Snapshot{Body: common.RawMessage(`{"prompt":"safe"}`)}}
	require.NoError(t, store.Save(&record))
	loaded, err := store.Read("request-one")
	require.NoError(t, err)
	assert.Equal(t, "task-one", loaded.TaskID)
	assert.Greater(t, loaded.ExpiresAt, now.Unix())
	files, err := os.ReadDir(dir)
	require.NoError(t, err)
	require.Len(t, files, 2)
	for _, file := range files {
		assert.NotContains(t, file.Name(), "request-one")
	}
	record.RequestID = "expired"
	record.CreatedAt = now.Add(-8 * 24 * time.Hour).Unix()
	record.ExpiresAt = record.CreatedAt + int64(store.Retention.Seconds())
	require.NoError(t, store.Save(&record))
	_, err = store.Read("expired")
	assert.ErrorIs(t, err, os.ErrNotExist)
	require.NoError(t, store.Cleanup())
	_, err = os.Stat(filepath.Join(dir, "unrelated.json"))
	require.NoError(t, err)
	store.MaxBytes = 16
	assert.Error(t, store.Save(&Record{RequestID: "too-large", CreatedAt: now.Unix(), Original: record.Original}))
	files, err = os.ReadDir(dir)
	require.NoError(t, err)
	for _, file := range files {
		assert.Equal(t, ".json", filepath.Ext(file.Name()))
	}
}
