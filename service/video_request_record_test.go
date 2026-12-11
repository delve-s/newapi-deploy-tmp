package service

import (
	"context"
	"errors"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/QuantumNous/new-api/common"
	"github.com/QuantumNous/new-api/constant"
	"github.com/QuantumNous/new-api/pkg/jsplugin"
	"github.com/gin-gonic/gin"
	"github.com/stretchr/testify/require"
)

type unavailableVideoSnapshotReader struct {
	common.BodyStorage
}

func (s unavailableVideoSnapshotReader) NewReader() (io.ReadCloser, error) {
	return nil, errors.New("diagnostic replay unavailable")
}

func TestVideoRequestRecordCopyFailurePreservesMainRequest(t *testing.T) {
	t.Setenv("VIDEO_REQUEST_RECORD_ENABLED", "true")
	t.Setenv("VIDEO_REQUEST_RECORD_DIR", t.TempDir())
	require.NoError(t, InitVideoRequestRecords())
	t.Cleanup(func() {
		require.NoError(t, CloseVideoRequestRecords(context.Background()))
		videoRequestRecords.store, videoRequestRecords.writer = nil, nil
	})
	payload := `{"model":"video","images":["https://files.example/ref.png"]}`
	storage, err := common.CreateBodyStorage([]byte(payload))
	require.NoError(t, err)
	t.Cleanup(func() { require.NoError(t, storage.Close()) })
	engine := gin.New()
	engine.POST("/v1/videos", func(c *gin.Context) {
		c.Set(common.RequestIdKey, "copy-failure")
		c.Set(common.KeyBodyStorage, unavailableVideoSnapshotReader{storage})
	}, VideoRequestRecordMiddleware(), func(c *gin.Context) {
		body, err := io.ReadAll(c.Request.Body)
		require.NoError(t, err)
		c.Data(http.StatusOK, "application/json", body)
	})
	response := httptest.NewRecorder()
	engine.ServeHTTP(response, httptest.NewRequest(http.MethodPost, "/v1/videos", http.NoBody))
	require.Equal(t, http.StatusOK, response.Code)
	require.Equal(t, payload, response.Body.String())
	require.NoError(t, CloseVideoRequestRecords(context.Background()))
	record, err := ReadVideoRequestRecord("copy-failure")
	require.NoError(t, err)
	require.Equal(t, "body_storage_unavailable", record.Original.Omitted)
}

func TestVideoRequestRecordStartupDiskFailureDisablesOnlyRecording(t *testing.T) {
	dir := filepath.Join(t.TempDir(), "not-a-directory")
	require.NoError(t, os.WriteFile(dir, []byte("existing file"), 0600))
	t.Setenv("VIDEO_REQUEST_RECORD_ENABLED", "true")
	t.Setenv("VIDEO_REQUEST_RECORD_DIR", dir)
	require.NoError(t, InitVideoRequestRecords())
	require.Nil(t, videoRequestRecords.store)
	engine := gin.New()
	engine.POST("/v1/videos", VideoRequestRecordMiddleware(), func(c *gin.Context) {
		body, err := io.ReadAll(c.Request.Body)
		require.NoError(t, err)
		c.Data(http.StatusOK, "application/json", body)
	})
	response := httptest.NewRecorder()
	engine.ServeHTTP(response, httptest.NewRequest(http.MethodPost, "/v1/videos", strings.NewReader(`{"model":"video"}`)))
	require.Equal(t, http.StatusOK, response.Code)
	require.JSONEq(t, `{"model":"video"}`, response.Body.String())
}

func TestVideoRequestRecordNativeScopeAndGenericVideoDetection(t *testing.T) {
	t.Setenv("VIDEO_REQUEST_RECORD_ENABLED", "true")
	t.Setenv("VIDEO_REQUEST_RECORD_DIR", t.TempDir())
	require.NoError(t, InitVideoRequestRecords())
	t.Cleanup(func() {
		require.NoError(t, CloseVideoRequestRecords(context.Background()))
		videoRequestRecords.store, videoRequestRecords.writer = nil, nil
	})
	engine := gin.New()
	engine.Use(func(c *gin.Context) {
		c.Set(common.RequestIdKey, c.GetHeader("X-Test-ID"))
		c.Next()
		common.CleanupBodyStorage(c)
	})
	assertUncaptured := func(c *gin.Context) {
		_, captured := c.Get(videoRequestRecordContextKey)
		require.False(t, captured)
		_, cached := c.Get(common.KeyBodyStorage)
		require.False(t, cached)
		body, err := io.ReadAll(c.Request.Body)
		require.NoError(t, err)
		c.Data(http.StatusOK, "application/json", body)
	}
	engine.POST("/native/image", func(c *gin.Context) {
		c.Set(jsplugin.ContextKeyPinnedRoute, jsplugin.PinnedRoute{Route: jsplugin.Route{Action: "image_generation"}})
	}, VideoRequestRecordMiddleware(), assertUncaptured)
	engine.POST("/native/query", func(c *gin.Context) {
		c.Set(jsplugin.ContextKeyPinnedRoute, jsplugin.PinnedRoute{Route: jsplugin.Route{Type: jsplugin.RouteTypeQuery, Action: constant.TaskActionTextToVideo}})
	}, VideoRequestRecordMiddleware(), assertUncaptured)
	engine.POST("/v1/tasks/:key", VideoRequestRecordMiddleware(), func(c *gin.Context) {
		body, err := io.ReadAll(c.Request.Body)
		require.NoError(t, err)
		require.JSONEq(t, `{"video_urls":["https://files.example/ref.mp4"]}`, string(body))
		c.Set("task_action", constant.TaskActionReferenceToVideo)
		outgoing, err := http.NewRequest(http.MethodPost, "https://upstream.example/submit", strings.NewReader(`{"videos":["https://files.example/ref.mp4"]}`))
		require.NoError(t, err)
		outgoing.Header.Set("Content-Type", "application/json")
		CaptureVideoRequestAttempt(c, constant.TaskActionReferenceToVideo, 13, outgoing)
		LinkVideoRequestTask(c, "task-generic")
		c.Status(http.StatusAccepted)
	})
	for _, path := range []string{"/native/image", "/native/query", "/v1/tasks/video"} {
		request := httptest.NewRequest(http.MethodPost, path, strings.NewReader(`{"video_urls":["https://files.example/ref.mp4"]}`))
		request.Header.Set("Content-Type", "application/json")
		request.Header.Set("X-Test-ID", path)
		response := httptest.NewRecorder()
		engine.ServeHTTP(response, request)
		require.Less(t, response.Code, 300)
	}
	require.NoError(t, CloseVideoRequestRecords(context.Background()))
	_, err := ReadVideoRequestRecord("/native/image")
	require.ErrorIs(t, err, os.ErrNotExist)
	_, err = ReadVideoRequestRecord("/native/query")
	require.ErrorIs(t, err, os.ErrNotExist)
	record, err := ReadVideoRequestRecord("/v1/tasks/video")
	require.NoError(t, err)
	require.Contains(t, string(record.Original.Body), "video_urls")
	require.Contains(t, string(record.Attempts[0].Body.Body), `"videos"`)
}

func TestImageRequestRecordPathDecision(t *testing.T) {
	require.True(t, imageRecordPath("/v1/images/generations"))
	require.True(t, imageRecordPath("/v1/images/edits"))
	require.True(t, imageRecordPath("/v1beta/models/gemini-3-pro-image-n06:generatecontent"))
	require.True(t, imageRecordPath("/v1beta/models/gemini-nano-banana-2.1-n18:streamgeneratecontent"))
	require.False(t, imageRecordPath("/v1beta/models/gemini-4-carbon:generatecontent"))
	require.False(t, imageRecordPath("/v1/chat/completions"))
	require.False(t, imageRecordPath("/v1/images/content/private-access"))
}

func TestVideoRequestRecordCapturesSynchronousImageRequests(t *testing.T) {
	t.Setenv("VIDEO_REQUEST_RECORD_ENABLED", "true")
	t.Setenv("VIDEO_REQUEST_RECORD_DIR", t.TempDir())
	require.NoError(t, InitVideoRequestRecords())
	t.Cleanup(func() {
		require.NoError(t, CloseVideoRequestRecords(context.Background()))
		videoRequestRecords.store, videoRequestRecords.writer = nil, nil
	})
	engine := gin.New()
	engine.Use(func(c *gin.Context) {
		c.Set(common.RequestIdKey, c.GetHeader("X-Test-ID"))
		c.Next()
		common.CleanupBodyStorage(c)
	})
	engine.POST("/v1/images/generations", VideoRequestRecordMiddleware(), func(c *gin.Context) {
		body, err := io.ReadAll(c.Request.Body)
		require.NoError(t, err)
		c.Data(http.StatusOK, "application/json", body)
	})
	engine.POST("/v1/images/edits", VideoRequestRecordMiddleware(), func(c *gin.Context) {
		c.String(http.StatusBadRequest, "invalid request")
	})
	engine.POST("/v1/chat/completions", VideoRequestRecordMiddleware(), func(c *gin.Context) {
		body, err := io.ReadAll(c.Request.Body)
		require.NoError(t, err)
		c.Data(http.StatusOK, "application/json", body)
	})
	for _, tc := range []struct {
		path   string
		body   string
		status int
	}{
		{"/v1/images/generations", `{"model":"gpt-image-2-N18","prompt":"a red apple","size":"1024x1024"}`, http.StatusOK},
		{"/v1/images/edits", `{"model":"gpt-image-2-N18","prompt":"edit please"}`, http.StatusBadRequest},
		{"/v1/chat/completions", `{"model":"gemini-4-carbon","messages":[{"role":"user","content":"hello"}]}`, http.StatusOK},
	} {
		request := httptest.NewRequest(http.MethodPost, tc.path, strings.NewReader(tc.body))
		request.Header.Set("Content-Type", "application/json")
		request.Header.Set("X-Test-ID", tc.path)
		response := httptest.NewRecorder()
		engine.ServeHTTP(response, request)
		require.Equal(t, tc.status, response.Code)
	}
	require.NoError(t, CloseVideoRequestRecords(context.Background()))
	record, err := ReadVideoRequestRecord("/v1/images/generations")
	require.NoError(t, err)
	require.Equal(t, "completed", record.Outcome)
	require.Contains(t, string(record.Original.Body), "a red apple")
	require.NotContains(t, string(record.Original.Body), "sk-")
	record, err = ReadVideoRequestRecord("/v1/images/edits")
	require.NoError(t, err)
	require.Equal(t, "rejected", record.Outcome)
	require.Contains(t, string(record.Original.Body), "edit please")
	_, err = ReadVideoRequestRecord("/v1/chat/completions")
	require.ErrorIs(t, err, os.ErrNotExist)
}
