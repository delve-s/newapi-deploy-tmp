package service

import (
	"bytes"
	"context"
	"encoding/base64"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"os"
	"strconv"
	"strings"
	"time"

	"github.com/QuantumNous/new-api/common"
	"github.com/QuantumNous/new-api/logger"
	"github.com/QuantumNous/new-api/model"
	"github.com/gin-gonic/gin"
	"github.com/minio/minio-go/v7"
	"github.com/minio/minio-go/v7/pkg/credentials"
)

// Object storage replaces b64_json image payloads with public links whenever
// it is configured. Callers receive URLs without changing any request fields.
const (
	imageResponseURLContextKey = "image_response_url_requested"
	imageStorageURLsContextKey = "image_storage_urls"
	imageStorageContextTimeout = 20 * time.Second
)

var (
	imageObjectStorage struct {
		putter     objectPutter
		bucket     string
		publicBase string
		enabled    bool
		maxBytes   int
	}
	imageObjectStorageErr = errors.New("image object storage is not configured")
)

// objectPutter is the minimal MinIO surface the gateway needs; tests replace it.
type objectPutter interface {
	PutObject(ctx context.Context, bucket, object string, reader io.Reader, size int64, opts minio.PutObjectOptions) (minio.UploadInfo, error)
}

// InitImageObjectStorage validates configuration at startup. Missing or
// invalid configuration disables the feature instead of failing startup.
func InitImageObjectStorage() {
	imageObjectStorage.putter, imageObjectStorage.bucket, imageObjectStorage.publicBase, imageObjectStorage.enabled, imageObjectStorage.maxBytes = nil, "", "", false, 0
	if !common.GetEnvOrDefaultBool("IMAGE_OBJECT_STORAGE_ENABLED", false) {
		return
	}
	endpoint := strings.TrimSpace(common.GetEnvOrDefaultString("IMAGE_OBJECT_STORAGE_ENDPOINT", ""))
	accessKey := strings.TrimSpace(common.GetEnvOrDefaultString("IMAGE_OBJECT_STORAGE_ACCESS_KEY", ""))
	secretKey := strings.TrimSpace(common.GetEnvOrDefaultString("IMAGE_OBJECT_STORAGE_SECRET_KEY", ""))
	bucket := strings.TrimSpace(common.GetEnvOrDefaultString("IMAGE_OBJECT_STORAGE_BUCKET", ""))
	publicBase := strings.TrimRight(strings.TrimSpace(common.GetEnvOrDefaultString("IMAGE_OBJECT_STORAGE_PUBLIC_URL", "")), "/")
	maxImageMB := 20
	if raw, exists := os.LookupEnv("IMAGE_OBJECT_STORAGE_MAX_IMAGE_MB"); exists {
		value, err := strconv.Atoi(raw)
		if err != nil || value < 1 || value > 256 {
			logger.LogError(nil, common.LogText("image object storage disabled: invalid IMAGE_OBJECT_STORAGE_MAX_IMAGE_MB"))
			return
		}
		maxImageMB = value
	}
	if endpoint == "" || accessKey == "" || secretKey == "" || bucket == "" || publicBase == "" {
		logger.LogError(nil, common.LogText("image object storage disabled: incomplete configuration"))
		return
	}
	parsed, err := url.Parse(publicBase)
	if err != nil || (parsed.Scheme != "http" && parsed.Scheme != "https") || parsed.Host == "" || strings.Contains(publicBase, "?") || strings.Contains(publicBase, "#") {
		logger.LogError(nil, common.LogText("image object storage disabled: invalid public URL"))
		return
	}
	secure := true
	if parsedEndpoint, parseErr := url.Parse(endpoint); parseErr == nil && parsedEndpoint.Scheme != "" {
		if parsedEndpoint.Scheme == "http" {
			secure = false
		}
		endpoint = parsedEndpoint.Host
	}
	client, err := minio.New(endpoint, &minio.Options{
		Creds:  credentials.NewStaticV4(accessKey, secretKey, ""),
		Secure: secure,
	})
	if err != nil {
		logger.LogError(nil, common.LogText("image object storage disabled: %v", err))
		return
	}
	imageObjectStorage.putter = client
	imageObjectStorage.bucket = bucket
	imageObjectStorage.publicBase = publicBase
	imageObjectStorage.enabled = true
	imageObjectStorage.maxBytes = maxImageMB << 20
	logger.LogInfo(nil, common.LogText("image object storage enabled"))
}

// MarkImageResponseURLRequested records that the client explicitly asked for
// URL responses before the request is converted and sent upstream.
func MarkImageResponseURLRequested(c *gin.Context) {
	c.Set(imageResponseURLContextKey, true)
}

// RewriteOpenAIImageResponseWithURLs stores b64_json payloads on the configured
// object storage and replaces them with public URLs. Any failure keeps the
// original payload so the client always receives a usable response.
func RewriteOpenAIImageResponseWithURLs(c *gin.Context, body []byte) []byte {
	if !imageObjectStorage.enabled || c == nil {
		return body
	}
	var response map[string]any
	if err := common.Unmarshal(body, &response); err != nil {
		return body
	}
	data, ok := response["data"].([]any)
	if !ok || len(data) == 0 {
		return body
	}
	requestID := c.GetString(common.RequestIdKey)
	urls := make([]string, 0, len(data))
	changed := false
	for index, item := range data {
		entry, ok := item.(map[string]any)
		if !ok {
			continue
		}
		// Case 1: upstream returned b64_json; decode and upload.
		encoded, ok := entry["b64_json"].(string)
		if ok && strings.TrimSpace(encoded) != "" {
			image, err := decodeImageBase64(encoded)
			if err != nil || len(image) == 0 {
				continue
			}
			objectURL, err := putImage(c.Request.Context(), requestID, index, image)
			if err != nil {
				logger.LogError(c, common.LogText("image object storage upload failed: %v", err))
				continue
			}
			delete(entry, "b64_json")
			entry["url"] = objectURL
			urls = append(urls, objectURL)
			changed = true
			continue
		}
		// Case 2: upstream returned a URL; download and re-upload so the
		// client gets a MinIO link with the bucket's own lifecycle.
		upstreamURL, ok := entry["url"].(string)
		if ok && strings.TrimSpace(upstreamURL) != "" && !IsMinIOPublicURL(upstreamURL) {
			image, err := downloadImage(c.Request.Context(), upstreamURL)
			if err != nil {
				logger.LogError(c, common.LogText("image object storage download failed: %v", err))
				continue
			}
			objectURL, err := putImage(c.Request.Context(), requestID, index, image)
			if err != nil {
				logger.LogError(c, common.LogText("image object storage upload failed: %v", err))
				continue
			}
			entry["url"] = objectURL
			urls = append(urls, objectURL)
			changed = true
		}
	}
	if !changed {
		return body
	}
	rewritten, err := common.Marshal(response)
	if err != nil {
		return body
	}
	c.Set(imageStorageURLsContextKey, urls)
	return rewritten
}

// IsMinIOPublicURL reports whether a URL already points at the configured
// public object storage. Such links serve the image directly and must not be
// rewritten to the gateway proxy.
func IsMinIOPublicURL(rawURL string) bool {
	if !imageObjectStorage.enabled || imageObjectStorage.publicBase == "" {
		return false
	}
	return strings.HasPrefix(rawURL, imageObjectStorage.publicBase+"/")
}

// downloadImage fetches a bounded image from an upstream URL so it can be
// re-uploaded to object storage. It never follows redirects to non-image
// content and respects the configured size limit.
func downloadImage(ctx context.Context, rawURL string) ([]byte, error) {
	if !imageObjectStorage.enabled {
		return nil, imageObjectStorageErr
	}
	if ctx == nil {
		ctx = context.Background()
	}
	ctx, cancel := context.WithTimeout(ctx, imageStorageContextTimeout)
	defer cancel()
	request, err := http.NewRequestWithContext(ctx, http.MethodGet, rawURL, nil)
	if err != nil {
		return nil, err
	}
	request.Header.Set("User-Agent", "Mozilla/5.0")
	response, err := http.DefaultClient.Do(request)
	if err != nil {
		return nil, err
	}
	defer response.Body.Close()
	if response.StatusCode != http.StatusOK {
		return nil, fmt.Errorf("image download failed: HTTP %d", response.StatusCode)
	}
	if response.ContentLength > int64(imageObjectStorage.maxBytes) {
		return nil, fmt.Errorf("image download exceeds size limit")
	}
	image, err := io.ReadAll(io.LimitReader(response.Body, int64(imageObjectStorage.maxBytes)+1))
	if err != nil {
		return nil, err
	}
	if len(image) == 0 || len(image) > imageObjectStorage.maxBytes {
		return nil, fmt.Errorf("image download is empty or exceeds size limit")
	}
	contentType := strings.TrimSpace(response.Header.Get("Content-Type"))
	if contentType == "" || !strings.HasPrefix(contentType, "image/") {
		contentType = detectImageContentType(image)
	}
	return image, nil
}

// RecordUpstreamImageURLs logs the gateway proxy URLs for responses whose
// upstream already returned links. The client receives the same proxy URLs
// through PublicRelayPayload; this only makes them visible to administrators.
var buildImageProxyURL = BuildRelayImageURL

func RecordUpstreamImageURLs(c *gin.Context, body []byte, channelID int) {
	if c == nil {
		return
	}
	// MinIO rewrite already produced public links for this request.
	if _, exists := c.Get(imageStorageURLsContextKey); exists {
		return
	}
	var response struct {
		Data []struct {
			URL string `json:"url"`
		} `json:"data"`
	}
	if err := common.Unmarshal(body, &response); err != nil {
		return
	}
	urls := make([]string, 0, len(response.Data))
	for _, item := range response.Data {
		if strings.TrimSpace(item.URL) == "" {
			continue
		}
		proxyURL, err := buildImageProxyURL(item.URL, channelID)
		if err != nil {
			continue
		}
		urls = append(urls, proxyURL)
	}
	if len(urls) > 0 {
		c.Set(imageStorageURLsContextKey, urls)
	}
}

// AppendImageStorageURLs records the public links produced for one request in
// its consume log. The links remain useful until the bucket lifecycle expires
// the objects; no credentials are stored.
func AppendImageStorageURLs(c *gin.Context, other *model.LogOther) {
	if c == nil || other == nil {
		return
	}
	value, exists := c.Get(imageStorageURLsContextKey)
	if !exists {
		return
	}
	urls, ok := value.([]string)
	if !ok || len(urls) == 0 {
		return
	}
	other.SetPublic("image_urls", urls)
}

func decodeImageBase64(encoded string) ([]byte, error) {
	if value, err := base64.StdEncoding.DecodeString(encoded); err == nil {
		return value, nil
	}
	return base64.RawStdEncoding.DecodeString(encoded)
}

func putImage(ctx context.Context, requestID string, index int, image []byte) (string, error) {
	if !imageObjectStorage.enabled || imageObjectStorage.putter == nil {
		return "", imageObjectStorageErr
	}
	if len(image) > imageObjectStorage.maxBytes {
		return "", fmt.Errorf("image exceeds object storage size limit: %d bytes", len(image))
	}
	if ctx == nil {
		ctx = context.Background()
	}
	ctx, cancel := context.WithTimeout(ctx, imageStorageContextTimeout)
	defer cancel()
	contentType := detectImageContentType(image)
	object := fmt.Sprintf("images/%s/%s-%d%s", time.Now().UTC().Format("20060102"), storageObjectName(requestID), index, imageExtension(contentType))
	_, err := imageObjectStorage.putter.PutObject(ctx, imageObjectStorage.bucket, object, bytes.NewReader(image), int64(len(image)), minio.PutObjectOptions{ContentType: contentType})
	if err != nil {
		return "", err
	}
	return imageObjectStorage.publicBase + "/" + object, nil
}

func storageObjectName(requestID string) string {
	if requestID == "" {
		return fmt.Sprintf("%d", time.Now().UnixNano())
	}
	return requestID
}

func detectImageContentType(image []byte) string {
	switch {
	case len(image) >= 8 && string(image[:8]) == "\x89PNG\r\n\x1a\n":
		return "image/png"
	case len(image) >= 3 && image[0] == 0xFF && image[1] == 0xD8 && image[2] == 0xFF:
		return "image/jpeg"
	case len(image) >= 12 && string(image[:4]) == "RIFF" && string(image[8:12]) == "WEBP":
		return "image/webp"
	case len(image) >= 6 && (string(image[:6]) == "GIF87a" || string(image[:6]) == "GIF89a"):
		return "image/gif"
	default:
		return "application/octet-stream"
	}
}

func imageExtension(contentType string) string {
	switch contentType {
	case "image/png":
		return ".png"
	case "image/jpeg":
		return ".jpg"
	case "image/webp":
		return ".webp"
	case "image/gif":
		return ".gif"
	default:
		return ".bin"
	}
}
