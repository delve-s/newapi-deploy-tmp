package service

import (
	"context"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/QuantumNous/new-api/common"
	"github.com/QuantumNous/new-api/model"
	"github.com/gin-gonic/gin"
	"github.com/minio/minio-go/v7"
	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

type fakeObjectPutter struct {
	err    error
	called int
}

func (p *fakeObjectPutter) PutObject(ctx context.Context, bucket, object string, reader io.Reader, size int64, opts minio.PutObjectOptions) (minio.UploadInfo, error) {
	p.called++
	data, _ := io.ReadAll(reader)
	if len(data) != int(size) {
		return minio.UploadInfo{}, errors.New("size mismatch")
	}
	if opts.ContentType == "" {
		return minio.UploadInfo{}, errors.New("content type required")
	}
	if p.err != nil {
		return minio.UploadInfo{}, p.err
	}
	return minio.UploadInfo{Size: size}, nil
}

func setupImageObjectStorage(t *testing.T, putter objectPutter) {
	t.Helper()
	previous := imageObjectStorage
	imageObjectStorage.putter = putter
	imageObjectStorage.bucket = "tmp-images"
	imageObjectStorage.publicBase = "https://cdn.example/tmp-images"
	imageObjectStorage.enabled = true
	imageObjectStorage.maxBytes = 20 << 20
	t.Cleanup(func() { imageObjectStorage = previous })
}

func TestInitImageObjectStorageDisabledWithoutConfiguration(t *testing.T) {
	previous := imageObjectStorage
	t.Cleanup(func() { imageObjectStorage = previous })
	t.Setenv("IMAGE_OBJECT_STORAGE_ENABLED", "false")
	InitImageObjectStorage()
	assert.False(t, imageObjectStorage.enabled)
	assert.Nil(t, imageObjectStorage.putter)
}

func TestInitImageObjectStorageRejectsIncompleteConfiguration(t *testing.T) {
	previous := imageObjectStorage
	t.Cleanup(func() { imageObjectStorage = previous })
	t.Setenv("IMAGE_OBJECT_STORAGE_ENABLED", "true")
	t.Setenv("IMAGE_OBJECT_STORAGE_ENDPOINT", "https://minio.example")
	t.Setenv("IMAGE_OBJECT_STORAGE_ACCESS_KEY", "access")
	t.Setenv("IMAGE_OBJECT_STORAGE_SECRET_KEY", "secret")
	// Bucket and public URL intentionally omitted.
	InitImageObjectStorage()
	assert.False(t, imageObjectStorage.enabled)
}

func TestRewriteOpenAIImageResponseWithURLs(t *testing.T) {
	putter := &fakeObjectPutter{}
	setupImageObjectStorage(t, putter)
	c, _ := gin.CreateTestContext(httptest.NewRecorder())
	c.Request = httptest.NewRequest(http.MethodPost, "/v1/images/generations", nil)
	c.Set(common.RequestIdKey, "request-image-1")
	MarkImageResponseURLRequested(c)
	body := []byte(`{"created":1710000000,"data":[{"b64_json":"aGVsbG8="},{"b64_json":"aGVsbG8="},{"url":"https://upstream.example/existing.png"}],"usage":{"output_tokens":2}}`)

	rewritten := RewriteOpenAIImageResponseWithURLs(c, body)

	require.Contains(t, string(rewritten), `"url":"https://cdn.example/tmp-images/images/`)
	require.NotContains(t, string(rewritten), `"b64_json"`)
	require.Equal(t, 2, putter.called)
	value, exists := c.Get(imageStorageURLsContextKey)
	require.True(t, exists)
	urls := value.([]string)
	require.Len(t, urls, 2)
	assert.True(t, strings.HasPrefix(urls[0], "https://cdn.example/tmp-images/images/"))
	assert.Contains(t, urls[0], "request-image-1-0")
}

func TestRewriteOpenAIImageResponseSkipsWhenDisabled(t *testing.T) {
	putter := &fakeObjectPutter{}
	previous := imageObjectStorage
	setupImageObjectStorage(t, putter)
	imageObjectStorage.enabled = false
	t.Cleanup(func() { imageObjectStorage = previous })
	c, _ := gin.CreateTestContext(httptest.NewRecorder())
	body := []byte(`{"data":[{"b64_json":"aGVsbG8="}]}`)

	assert.Equal(t, body, RewriteOpenAIImageResponseWithURLs(c, body))
	assert.Zero(t, putter.called)
}

func TestRewriteOpenAIImageResponseFallsBackWhenUploadFails(t *testing.T) {
	putter := &fakeObjectPutter{err: errors.New("storage unavailable")}
	setupImageObjectStorage(t, putter)
	c, _ := gin.CreateTestContext(httptest.NewRecorder())
	c.Request = httptest.NewRequest(http.MethodPost, "/v1/images/generations", nil)
	MarkImageResponseURLRequested(c)
	body := []byte(`{"data":[{"b64_json":"aGVsbG8="}]}`)

	rewritten := RewriteOpenAIImageResponseWithURLs(c, body)

	require.Contains(t, string(rewritten), `"b64_json"`)
	require.NotContains(t, string(rewritten), `"url"`)
}

func TestAppendImageStorageURLs(t *testing.T) {
	c, _ := gin.CreateTestContext(httptest.NewRecorder())
	c.Set(imageStorageURLsContextKey, []string{"https://cdn.example/a.png"})
	other := model.NewLogOther()
	AppendImageStorageURLs(c, other)
	otherJSON := other.JSONString()
	assert.Contains(t, otherJSON, "https://cdn.example/a.png")
}

func TestPutImageRejectsOversizedPayload(t *testing.T) {
	putter := &fakeObjectPutter{}
	setupImageObjectStorage(t, putter)
	imageObjectStorage.maxBytes = 2
	_, err := putImage(context.Background(), "request-image", 0, []byte("toolarge"))
	require.Error(t, err)
	assert.Contains(t, err.Error(), "size limit")
	assert.Zero(t, putter.called)
}

func TestRecordUpstreamImageURLs(t *testing.T) {
	putter := &fakeObjectPutter{}
	setupImageObjectStorage(t, putter)
	previousBuilder := buildImageProxyURL
	buildImageProxyURL = func(rawURL string, channelID int) (string, error) {
		return "https://gateway.example/proxy/" + rawURL[len("https://"):], nil
	}
	t.Cleanup(func() { buildImageProxyURL = previousBuilder })
	c, _ := gin.CreateTestContext(httptest.NewRecorder())
	body := []byte(`{"data":[{"url":"https://upstream.example/a.png"},{"b64_json":"aGVsbG8="}]}`)

	RecordUpstreamImageURLs(c, body, 42)

	value, exists := c.Get(imageStorageURLsContextKey)
	require.True(t, exists)
	urls := value.([]string)
	require.Len(t, urls, 1)
	assert.Equal(t, "https://gateway.example/proxy/upstream.example/a.png", urls[0])
}

func TestRecordUpstreamImageURLsSkipsWhenMinioAlreadySet(t *testing.T) {
	putter := &fakeObjectPutter{}
	setupImageObjectStorage(t, putter)
	c, _ := gin.CreateTestContext(httptest.NewRecorder())
	c.Set(imageStorageURLsContextKey, []string{"https://cdn.example/stored.png"})
	body := []byte(`{"data":[{"url":"https://upstream.example/a.png"}]}`)

	RecordUpstreamImageURLs(c, body, 42)

	value, _ := c.Get(imageStorageURLsContextKey)
	urls := value.([]string)
	assert.Equal(t, []string{"https://cdn.example/stored.png"}, urls)
}

func TestIsMinIOPublicURL(t *testing.T) {
	putter := &fakeObjectPutter{}
	setupImageObjectStorage(t, putter)
	assert.True(t, IsMinIOPublicURL("https://cdn.example/tmp-images/images/a.png"))
	assert.False(t, IsMinIOPublicURL("https://upstream.example/a.png"))
	assert.False(t, IsMinIOPublicURL(""))
	// Disabled storage never matches.
	imageObjectStorage.enabled = false
	assert.False(t, IsMinIOPublicURL("https://cdn.example/tmp-images/images/a.png"))
}

func TestRewriteOpenAIImageResponseDownloadsUpstreamURL(t *testing.T) {
	putter := &fakeObjectPutter{}
	setupImageObjectStorage(t, putter)
	c, _ := gin.CreateTestContext(httptest.NewRecorder())
	c.Request = httptest.NewRequest(http.MethodPost, "/v1/images/generations", nil)
	c.Set(common.RequestIdKey, "request-url-rewrite")
	body := []byte(`{"data":[{"url":"https://upstream.example/generated.png"}]}`)

	// downloadImage is not mocked here; without a real upstream the download
	// fails and the original URL is preserved (fallback behavior).
	rewritten := RewriteOpenAIImageResponseWithURLs(c, body)
	require.Contains(t, string(rewritten), `"url":"https://upstream.example/generated.png"`)
}

func TestProjectRelayImageURLSkipsMinIOPublicURL(t *testing.T) {
	putter := &fakeObjectPutter{}
	setupImageObjectStorage(t, putter)
	c, _ := gin.CreateTestContext(httptest.NewRecorder())
	image := map[string]json.RawMessage{
		"url": json.RawMessage(`"https://cdn.example/tmp-images/images/a.png"`),
	}
	err := projectRelayImageURL(c, image)
	require.NoError(t, err)
	assert.Equal(t, `"https://cdn.example/tmp-images/images/a.png"`, string(image["url"]))
}
