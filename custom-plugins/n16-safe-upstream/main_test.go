package main

import (
	"context"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"net/url"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

const mixedRequest = `{"model":"sd_2.0_mini_discount","prompt":"private prompt","duration":5,"resolution":"720p","aspect_ratio":"16:9","reference_images":["https://media.invalid/a.png?signature=secret"],"reference_videos":["https://media.invalid/v.mp4"],"reference_audios":["https://media.invalid/a.mp3"]}`

func submitFixture(h http.Handler, body, id string) *httptest.ResponseRecorder {
	r := httptest.NewRequest("POST", "http://internal/internal/v1/videos", strings.NewReader(body))
	r.Header.Set("Authorization", "Bearer fixture-secret")
	r.Header.Set("X-Video-Submit-ID", id)
	r.Header.Set("X-Client-Private", "must-not-escape")
	w := httptest.NewRecorder()
	h.ServeHTTP(w, r)
	return w
}

func pollFixture(h http.Handler, id string) *httptest.ResponseRecorder {
	r := httptest.NewRequest("GET", "http://internal/internal/v1/videos/"+id, nil)
	r.Header.Set("Authorization", "Bearer fixture-secret")
	w := httptest.NewRecorder()
	h.ServeHTTP(w, r)
	return w
}

func TestStagingDoesNotSpendUntilPersistedHostTaskPolls(t *testing.T) {
	var creates atomic.Int32
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		creates.Add(1)
		io.WriteString(w, `{"id":"mcp_committed","status":"queued"}`)
	}))
	defer upstream.Close()
	target, err := url.Parse(upstream.URL)
	require.NoError(t, err)
	dir := t.TempDir()
	h := newBoundary(target, upstream.Client().Transport, dir)
	r := httptest.NewRequest("POST", "http://internal/internal/v1/videos", strings.NewReader(mixedRequest))
	ctx, cancel := context.WithCancel(r.Context())
	r = r.WithContext(ctx)
	r.Header.Set("Authorization", "Bearer fixture-secret")
	r.Header.Set("X-Video-Submit-ID", "task_staged")
	w := httptest.NewRecorder()
	h.ServeHTTP(w, r)
	cancel() // Client left; the host may not have inserted its task. No poll means no spend.
	require.Equal(t, 200, w.Code)
	assert.JSONEq(t, `{"id":"task_staged","status":"queued"}`, w.Body.String())
	assert.Zero(t, creates.Load())
	files, err := os.ReadDir(dir)
	require.NoError(t, err)
	for _, f := range files {
		if strings.HasSuffix(f.Name(), ".json") {
			raw, err := os.ReadFile(filepath.Join(dir, f.Name()))
			require.NoError(t, err)
			for _, secret := range []string{"fixture-secret", "private prompt", "media.invalid", "signature=secret"} {
				assert.NotContains(t, string(raw), secret)
			}
		}
	}
}

func TestReceiptStoreHasOneProcessOwner(t *testing.T) {
	if runtime.GOOS != "linux" {
		t.Skip("production uses Linux advisory locks")
	}
	dir := t.TempDir()
	release, err := lockStore(dir)
	require.NoError(t, err)
	_, err = lockStore(dir)
	assert.Error(t, err, "two workers or live reconciliation must not own one receipt store")
	release()
	release, err = lockStore(dir)
	require.NoError(t, err)
	release()
}

func TestCommitAfterRestartAndUncertainCreationNeverReplays(t *testing.T) {
	var creates atomic.Int32
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		creates.Add(1)
		io.WriteString(w, `not-json`)
	}))
	defer upstream.Close()
	target, err := url.Parse(upstream.URL)
	require.NoError(t, err)
	dir := t.TempDir()
	body := `{"model":"sd_2.0_mini_discount","prompt":"scene","duration":5,"resolution":"720p","aspect_ratio":"16:9"}`
	w := submitFixture(newBoundary(target, upstream.Client().Transport, dir), body, "task_commit")
	require.Equal(t, 200, w.Code)
	require.Zero(t, creates.Load())
	h := newBoundary(target, upstream.Client().Transport, dir)
	require.Eventually(t, func() bool {
		w := pollFixture(h, "task_commit")
		return strings.Contains(w.Body.String(), `"reconciliation_required":true`)
	}, time.Second, 10*time.Millisecond)
	assert.EqualValues(t, 1, creates.Load())
	for range 2 {
		w := pollFixture(newBoundary(target, upstream.Client().Transport, dir), "task_commit")
		assert.Equal(t, 200, w.Code)
		assert.Contains(t, w.Body.String(), `"reconciliation_required":true`)
		assert.NotContains(t, w.Body.String(), "mcp_")
	}
	assert.EqualValues(t, 1, creates.Load())
	wrong := httptest.NewRequest("GET", "http://internal/internal/v1/videos/task_commit", nil)
	wrong.Header.Set("Authorization", "Bearer another-account")
	out := httptest.NewRecorder()
	h.ServeHTTP(out, wrong)
	assert.NotEqual(t, 200, out.Code)
	path := filepath.Join(dir, hash("Bearer fixture-secret\x00task_commit")+".json")
	raw, err := os.ReadFile(path)
	require.NoError(t, err)
	var rec receipt
	require.NoError(t, json.Unmarshal(raw, &rec))
	assert.Error(t, reconcileReceipt(path, "wrong-digest", "mcp_recovered", false))
	require.NoError(t, reconcileReceipt(path, rec.Digest, "mcp_recovered", false))
	raw, err = os.ReadFile(path)
	require.NoError(t, err)
	require.NoError(t, json.Unmarshal(raw, &rec))
	assert.Equal(t, "succeeded", rec.Phase)
	assert.Equal(t, "mcp_recovered", rec.TaskID)
	assert.EqualValues(t, 1, creates.Load())
	assert.Error(t, reconcileReceipt(path, rec.Digest, "", true), "a confirmed accepted task cannot later be marked not created")
}

func TestAllMediaAuditedBeforeGenerationAndReceiptSurvivesRestart(t *testing.T) {
	var creates, uploads, checks atomic.Int32
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		assert.Equal(t, "Bearer fixture-secret", r.Header.Get("Authorization"))
		assert.Empty(t, r.Header.Get("X-Video-Submit-ID"))
		assert.Empty(t, r.Header.Get("X-Client-Private"))
		var body map[string]any
		if r.Method == "POST" {
			require.NoError(t, json.NewDecoder(r.Body).Decode(&body))
		}
		switch r.URL.Path {
		case "/kyyReactApiServer/asset/seedance2/assetUpload":
			n := uploads.Add(1)
			assert.Contains(t, []string{"Image", "Video", "Audio"}, body["assetType"])
			assert.Equal(t, "sd_mini", body["model"])
			json.NewEncoder(w).Encode(map[string]any{"assetId": "asset-" + string(rune('a'+n)), "status": "PROCESSING"})
		case "/kyyReactApiServer/asset/seedance2/assetDetail":
			checks.Add(1)
			json.NewEncoder(w).Encode(map[string]any{"assetId": body["assetId"], "status": "ACTIVE"})
		case "/kyyReactApiServer/v2/model-center/tasks":
			assert.EqualValues(t, 3, checks.Load())
			creates.Add(1)
			for _, field := range []string{"reference_images", "reference_videos", "reference_audios"} {
				assert.True(t, strings.HasPrefix(body[field].([]any)[0].(string), "assetId://asset-"))
			}
			io.WriteString(w, `{"id":"mcp_fixture","status":"queued","upstream_url":"https://private.invalid","amount":123}`)
		default:
			assert.Equal(t, "/kyyReactApiServer/v2/model-center/tasks/mcp_fixture", r.URL.Path)
			io.WriteString(w, `{"status":"completed","totalTokens":194400,"video_url":"https://media.invalid/video"}`)
		}
	}))
	defer upstream.Close()
	target, err := url.Parse(upstream.URL + "/kyyReactApiServer")
	require.NoError(t, err)
	dir := t.TempDir()
	h := newBoundary(target, upstream.Client().Transport, dir)
	for range 2 {
		w := submitFixture(h, mixedRequest, "task_one")
		assert.Equal(t, 200, w.Code)
		assert.JSONEq(t, `{"id":"task_one","status":"queued"}`, w.Body.String())
	}
	assert.Zero(t, creates.Load())
	require.Eventually(t, func() bool { return strings.Contains(pollFixture(h, "task_one").Body.String(), `"status":"completed"`) }, time.Second, 10*time.Millisecond)
	assert.EqualValues(t, 1, creates.Load())
	assert.EqualValues(t, 3, uploads.Load())
	assert.EqualValues(t, 3, checks.Load())
	files, err := os.ReadDir(dir)
	require.NoError(t, err)
	require.Len(t, files, 1)
	saved, err := os.ReadFile(filepath.Join(dir, files[0].Name()))
	require.NoError(t, err)
	for _, secret := range []string{"fixture-secret", "private prompt", "signature=secret", "media.invalid"} {
		assert.NotContains(t, string(saved), secret)
	}
	w := submitFixture(newBoundary(target, upstream.Client().Transport, dir), strings.Replace(mixedRequest, `"duration":5`, `"duration":6`, 1), "task_one")
	assert.Equal(t, 400, w.Code)
	assert.EqualValues(t, 1, creates.Load())
}

func TestUnknownPaidSubmitNeverReplays(t *testing.T) {
	for _, reply := range []string{`{"id":""}`, `{"code":500,"msg":"upstream balance https://private.invalid"}`, `not-json`} {
		t.Run(reply, func(t *testing.T) {
			var count atomic.Int32
			upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) { count.Add(1); io.WriteString(w, reply) }))
			defer upstream.Close()
			target, err := url.Parse(upstream.URL)
			require.NoError(t, err)
			dir := t.TempDir()
			h := newBoundary(target, upstream.Client().Transport, dir)
			w := submitFixture(h, `{"model":"sd_2.0_mini_discount","prompt":"scene","duration":5,"resolution":"720p","aspect_ratio":"16:9"}`, "task_unknown")
			require.Equal(t, 200, w.Code)
			require.Eventually(t, func() bool {
				return strings.Contains(pollFixture(h, "task_unknown").Body.String(), `"reconciliation_required":true`)
			}, time.Second, 10*time.Millisecond)
			for range 2 {
				w := pollFixture(newBoundary(target, upstream.Client().Transport, dir), "task_unknown")
				assert.Equal(t, 200, w.Code)
				assert.NotContains(t, w.Body.String(), "private.invalid")
				assert.NotContains(t, w.Body.String(), "balance")
			}
			assert.EqualValues(t, 1, count.Load())
		})
	}
}

func TestFailedAuditNeverCreatesAndTransportErrorsStayPrivate(t *testing.T) {
	var created atomic.Int32
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch {
		case strings.HasSuffix(r.URL.Path, "assetUpload"):
			io.WriteString(w, `{"assetId":"asset-rejected","status":"PROCESSING"}`)
		case strings.HasSuffix(r.URL.Path, "assetDetail"):
			io.WriteString(w, `{"assetId":"asset-rejected","status":"FAILED","errorMessage":"vendor balance https://private.invalid"}`)
		default:
			created.Add(1)
		}
	}))
	defer upstream.Close()
	target, err := url.Parse(upstream.URL)
	require.NoError(t, err)
	h := newBoundary(target, upstream.Client().Transport, t.TempDir())
	w := submitFixture(h, mixedRequest, "task_failed")
	assert.Equal(t, 200, w.Code)
	require.Eventually(t, func() bool { return strings.Contains(pollFixture(h, "task_failed").Body.String(), `"status":"failed"`) }, time.Second, 10*time.Millisecond)
	assert.Zero(t, created.Load())
	assert.NotContains(t, w.Body.String(), "private.invalid")
}

func TestQueryForwardsUpstreamURLForDiagnosticsAndMasksPrivateFields(t *testing.T) {
	for _, status := range []int{200, 402, 500, 302} {
		t.Run(http.StatusText(status), func(t *testing.T) {
			upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				assert.Equal(t, "/kyyReactApiServer/v2/model-center/tasks/mcp_fixture", r.URL.Path)
				w.Header().Set("Location", "https://private.invalid")
				w.Header().Set("X-Supplier", "private")
				w.WriteHeader(status)
				io.WriteString(w, `{"id":"mcp_fixture","status":"completed","video_url":"https://media.invalid/video","usage.total_tokens":194400,"amount":123,"error":"supplier balance","upstream_url":"https://official-media.example/video.mp4?X-Tos-Signature=s"}`)
			}))
			defer upstream.Close()
			target, err := url.Parse(upstream.URL + "/kyyReactApiServer")
			require.NoError(t, err)
			dir := t.TempDir()
			require.NoError(t, saveReceipt(filepath.Join(dir, hash("Bearer fixture-secret\x00mcp_fixture")+".json"), &receipt{Version: 2, Phase: "succeeded", TaskID: "mcp_fixture"}))
			r := httptest.NewRequest("GET", "http://internal/internal/v1/videos/mcp_fixture", nil)
			r.Header.Set("Authorization", "Bearer fixture-secret")
			w := httptest.NewRecorder()
			newBoundary(target, upstream.Client().Transport, dir).ServeHTTP(w, r)
			assert.Empty(t, w.Header().Get("Location"))
			assert.Empty(t, w.Header().Get("X-Supplier"))
			assert.NotContains(t, w.Body.String(), "private.invalid")
			assert.NotContains(t, w.Body.String(), "amount")
			assert.NotContains(t, w.Body.String(), "supplier balance")
			if status == 200 {
				assert.Equal(t, 200, w.Code)
				assert.Contains(t, w.Body.String(), "194400")
				// The official link is kept for the administrator's task snapshot.
				assert.Contains(t, w.Body.String(), `"upstream_url":"https://official-media.example/video.mp4?X-Tos-Signature=s"`)
			} else {
				assert.NotContains(t, w.Body.String(), "upstream_url")
				assert.NotEqual(t, 200, w.Code)
			}
		})
	}
}
