package service

import (
	"context"
	"errors"
	"io"
	"net/http"
	"os"
	"strconv"
	"strings"
	"time"

	"github.com/QuantumNous/new-api/common"
	"github.com/QuantumNous/new-api/constant"
	"github.com/QuantumNous/new-api/logger"
	"github.com/QuantumNous/new-api/pkg/jsplugin"
	"github.com/QuantumNous/new-api/pkg/requestrecord"
	"github.com/gin-gonic/gin"
)

const videoRequestRecordContextKey = "video_request_record"

var videoRequestRecords struct {
	store        *requestrecord.Store
	writer       *requestrecord.Writer
	maxBodyBytes int
}

type videoRequestCapture struct {
	record requestrecord.Record
	video  bool
	image  bool
}

// InitVideoRequestRecords validates startup configuration. No snapshots are written into the primary or log database.
func InitVideoRequestRecords() error {
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	if err := CloseVideoRequestRecords(ctx); err != nil {
		return err
	}
	videoRequestRecords.store, videoRequestRecords.writer = nil, nil
	if !common.GetEnvOrDefaultBool("VIDEO_REQUEST_RECORD_ENABLED", false) {
		videoRequestRecords.store = nil
		return nil
	}
	days, bodyKB, diskMB := 7, 256, 1024
	for name, target := range map[string]*int{
		"VIDEO_REQUEST_RECORD_RETENTION_DAYS": &days,
		"VIDEO_REQUEST_RECORD_MAX_BODY_KB":    &bodyKB,
		"VIDEO_REQUEST_RECORD_MAX_DISK_MB":    &diskMB,
	} {
		if raw, exists := os.LookupEnv(name); exists {
			value, err := strconv.Atoi(raw)
			if err != nil {
				return errors.New("invalid video request record numeric configuration")
			}
			*target = value
		}
	}
	directory := common.GetEnvOrDefaultString("VIDEO_REQUEST_RECORD_DIR", "/data/video-request-records")
	if days < 1 || days > 365 || bodyKB < 16 || bodyKB > 1024 || diskMB < 16 || diskMB > 102400 || strings.TrimSpace(directory) == "" {
		return errors.New("invalid video request record configuration")
	}
	store := &requestrecord.Store{Directory: directory, Retention: time.Duration(days) * 24 * time.Hour, MaxBytes: int64(diskMB) << 20}
	if err := os.MkdirAll(directory, 0700); err != nil {
		logger.LogError(nil, common.LogText("video request recording disabled: %v", err))
		return nil
	}
	if err := os.Chmod(directory, 0700); err != nil {
		logger.LogError(nil, common.LogText("video request recording disabled: %v", err))
		return nil
	}
	if err := store.Cleanup(); err != nil {
		logger.LogError(nil, common.LogText("video request recording disabled: %v", err))
		return nil
	}
	videoRequestRecords.store, videoRequestRecords.maxBodyBytes = store, bodyKB<<10
	videoRequestRecords.writer = requestrecord.NewWriter(store.Save, func(err error) {
		logger.LogError(nil, common.LogText("video request record save failed: %v", err))
	})
	return nil
}

func CloseVideoRequestRecords(ctx context.Context) error {
	if videoRequestRecords.writer != nil {
		return videoRequestRecords.writer.Close(ctx)
	}
	return nil
}

func StartVideoRequestRecordCleanup() {
	store := videoRequestRecords.store
	if store == nil {
		return
	}
	go func() {
		ticker := time.NewTicker(time.Hour)
		defer ticker.Stop()
		for range ticker.C {
			if err := store.Cleanup(); err != nil {
				logger.LogError(nil, common.LogText("video request record cleanup failed: %v", err))
			}
		}
	}()
}

// VideoRequestRecordMiddleware must run after authentication and before any
// protocol/request plugin can rewrite the client body. It does not capture
// authentication headers. A failed submission remains discoverable by request ID.
func VideoRequestRecordMiddleware() gin.HandlerFunc {
	return func(c *gin.Context) {
		if videoRequestRecords.store == nil || c.Request.Method != http.MethodPost {
			c.Next()
			return
		}
		if _, exists := c.Get(videoRequestRecordContextKey); exists {
			c.Next()
			return
		}
		capture := &videoRequestCapture{record: requestrecord.Record{RequestID: c.GetString(common.RequestIdKey), CreatedAt: time.Now().Unix()}}
		path := strings.ToLower(c.Request.URL.Path)
		capture.video = path == "/v1/videos" || path == "/v1/video/generations" || strings.HasPrefix(path, "/v1/videos/")
		capture.image = imageRecordPath(path)
		if value, ok := c.Get(jsplugin.ContextKeyPinnedRoute); ok {
			if pinned, ok := value.(jsplugin.PinnedRoute); ok {
				if pinned.Route.Type == jsplugin.RouteTypeQuery {
					c.Next()
					return
				}
				capture.video = capture.video || videoRecordAction(pinned.Route.Action)
				if !capture.video && pinned.Route.Action != "" {
					c.Next()
					return
				}
			}
		}
		storage, err := common.GetBodyStorage(c)
		if err != nil {
			capture.record.Original.Omitted = "body_storage_unavailable"
		} else {
			// GetBodyStorage consumes/closes the incoming reader. Keep direct
			// Request.Body consumers working even if the diagnostic copy fails.
			c.Request.Body = io.NopCloser(storage)
			if reader, err := storage.NewReader(); err != nil {
				capture.record.Original.Omitted = "body_storage_unavailable"
			} else {
				capture.record.Original = requestrecord.Capture(reader, c.GetHeader("Content-Type"), videoRequestRecords.maxBodyBytes)
				_ = reader.Close()
			}
		}
		c.Set(videoRequestRecordContextKey, capture)
		defer func() {
			capture.video = capture.video || videoRecordAction(c.GetString("task_action"))
			if (!capture.video && !capture.image) || capture.record.RequestID == "" {
				return
			}
			if capture.image {
				// Synchronous image requests never persist a task; a 2xx reply
				// itself is the terminal outcome.
				capture.record.Outcome = "completed"
				if c.Writer.Status() >= 400 {
					capture.record.Outcome = "rejected"
				}
			} else {
				capture.record.Outcome = "submitted"
				if c.Writer.Status() >= 400 {
					capture.record.Outcome = "rejected"
				}
				if capture.record.TaskID == "" && capture.record.Outcome == "submitted" {
					capture.record.Outcome = "no_task_persisted"
				}
			}
			if err := videoRequestRecords.writer.Submit(&capture.record); err != nil {
				// Recording failures must not retry, refund or fail a generated video.
				logger.LogError(c, common.LogText("video request record save failed: %v", err))
			}
		}()
		c.Next()
	}
}

// CaptureVideoRequestAttempt uses the HTTP request's independent replay reader
// after all body and header conversions, immediately before transport dispatch.
// It never consumes, seeks or replaces the actual outbound body. The returned
// callback freezes transport evidence after the HTTP call and before saving.
func CaptureVideoRequestAttempt(c *gin.Context, action string, channelID int, request *http.Request) func(*http.Response, error) {
	value, exists := c.Get(videoRequestRecordContextKey)
	if !exists {
		return nil
	}
	capture, ok := value.(*videoRequestCapture)
	if !ok {
		return nil
	}
	capture.video = capture.video || videoRecordAction(action)
	if !capture.video {
		return nil
	}
	if len(capture.record.Attempts) >= 8 {
		capture.record.Limited = true
		return nil
	}
	snapshot := requestrecord.Snapshot{ContentType: request.Header.Get("Content-Type")}
	if request.GetBody == nil {
		snapshot.Omitted = "non_replayable_body"
	} else {
		reader, err := request.GetBody()
		if err != nil {
			snapshot.Omitted = "body_storage_unavailable"
		} else {
			snapshot = requestrecord.Capture(reader, snapshot.ContentType, videoRequestRecords.maxBodyBytes)
			_ = reader.Close()
		}
	}
	capture.record.Attempts = append(capture.record.Attempts, requestrecord.Attempt{Number: len(capture.record.Attempts) + 1, ChannelID: channelID, Body: snapshot})
	index := len(capture.record.Attempts) - 1
	traced, observation := requestrecord.ObserveTransport(request)
	*request = *traced
	return func(response *http.Response, err error) {
		capture.record.Attempts[index].Transport = observation.Finish(response, err)
	}
}

// imageRecordPath reports whether an inbound POST path belongs to synchronous
// image generation. OpenAI image endpoints are unambiguous; native Gemini
// image models are distinguished by the model segment of their generateContent
// path, matching the image and banana model families currently deployed.
func imageRecordPath(path string) bool {
	if path == "/v1/images/generations" || path == "/v1/images/edits" {
		return true
	}
	if !strings.Contains(path, ":generatecontent") && !strings.Contains(path, ":streamgeneratecontent") {
		return false
	}
	return strings.Contains(path, "image") || strings.Contains(path, "banana")
}
func videoRecordAction(action string) bool {
	switch constant.NormalizeTaskAction(action) {
	case constant.TaskActionTextToVideo, constant.TaskActionImageToVideo, constant.TaskActionFirstTailToVideo, constant.TaskActionReferenceToVideo, constant.TaskActionRemix:
		return true
	}
	return false
}

func LinkVideoRequestTask(c *gin.Context, taskID string) {
	if value, exists := c.Get(videoRequestRecordContextKey); exists {
		if capture, ok := value.(*videoRequestCapture); ok {
			capture.record.TaskID = taskID
		}
	}
}

func ReadVideoRequestRecord(requestID string) (*requestrecord.Record, error) {
	if videoRequestRecords.store == nil {
		return nil, os.ErrNotExist
	}
	return videoRequestRecords.store.Read(requestID)
}
