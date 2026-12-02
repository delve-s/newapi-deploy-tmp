// Private media preparation boundary. No ports may be published to the host.
// The receipt workflow follows the existing N15 boundary; it never retries an
// uncertain paid creation. N15's deployed files and routes are unchanged.
package main

import (
	"bytes"
	"context"
	"crypto/aes"
	"crypto/cipher"
	"crypto/rand"
	"crypto/sha256"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"errors"
	"flag"
	"io"
	"log"
	"net"
	"net/http"
	"net/url"
	"os"
	"os/signal"
	"path/filepath"
	"regexp"
	"runtime"
	"strings"
	"sync"
	"syscall"
	"time"
)

const safeMessage = "视频服务暂时不可用，请查看任务状态；提交结果不确定时请勿重复提交，持续异常请联系管理员。"

var internalID = regexp.MustCompile(`^[a-zA-Z0-9_-]{1,160}$`)
var assetID = regexp.MustCompile(`^asset-[a-zA-Z0-9-]{1,150}$`)
var families = map[string]string{"sd_2.0_mini_discount": "sd_mini", "sd_2.0_fast_discount": "sd_fast", "sd_2.0_discount": "sd", "sd_2.5_discount_v1": "sd_2.5"}

type receipt struct {
	Version      int               `json:"version"`
	Digest       string            `json:"digest"`
	Phase        string            `json:"phase"`
	Assets       map[string]string `json:"assets,omitempty"`
	TaskID       string            `json:"task_id,omitempty"`
	Payload      string            `json:"payload,omitempty"`
	ReconciledAt int64             `json:"reconciled_at,omitempty"`
}
type boundary struct {
	target    *url.URL
	transport http.RoundTripper
	directory string
	mu        sync.Mutex
	busy      map[string]bool
}

func newBoundary(target *url.URL, transport http.RoundTripper, directory string) http.Handler {
	return &boundary{target: target, transport: transport, directory: directory, busy: make(map[string]bool)}
}
func hash(s string) string { h := sha256.Sum256([]byte(s)); return hex.EncodeToString(h[:]) }

// Bind encrypted staging data to the submitting account without persisting its
// bearer key, prompt or signed media URLs. No paid work occurs during staging.
func receiptCipher(auth string) (cipher.AEAD, error) {
	key := sha256.Sum256([]byte("n16-staged-request-v2\x00" + auth))
	block, err := aes.NewCipher(key[:])
	if err != nil {
		return nil, err
	}
	return cipher.NewGCM(block)
}
func saveReceipt(path string, value *receipt) error {
	data, err := json.Marshal(value)
	if err != nil {
		return err
	}
	file, err := os.CreateTemp(filepath.Dir(path), ".receipt-")
	if err != nil {
		return err
	}
	defer os.Remove(file.Name())
	if err = file.Chmod(0600); err == nil {
		_, err = file.Write(data)
	}
	if err == nil {
		err = file.Sync()
	}
	closed := file.Close()
	if err != nil {
		return err
	}
	if closed != nil {
		return closed
	}
	if err = os.Rename(file.Name(), path); err != nil {
		return err
	}
	if runtime.GOOS == "windows" {
		return nil
	}
	dir, err := os.Open(filepath.Dir(path))
	if err != nil {
		return err
	}
	defer dir.Close()
	return dir.Sync()
}

func (b *boundary) persist(path string, value *receipt) error {
	b.mu.Lock()
	defer b.mu.Unlock()
	return saveReceipt(path, value)
}
func respond(w http.ResponseWriter, status int, body any) {
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.Header().Set("Cache-Control", "no-store")
	w.WriteHeader(status)
	json.NewEncoder(w).Encode(body)
}
func fail(w http.ResponseWriter, code string) {
	respond(w, 400, map[string]any{"error": map[string]string{"code": code, "message": safeMessage}})
}

// Request descriptors are never redirected or automatically replayed, and only
// the fixed account Authorization is sent; incoming debugging headers stay here.
func (b *boundary) request(ctx context.Context, method, path, auth string, body []byte) (map[string]any, error) {
	dest := *b.target
	dest.Path = strings.TrimRight(dest.Path, "/") + path
	dest.RawPath = ""
	dest.RawQuery = ""
	req, err := http.NewRequestWithContext(ctx, method, dest.String(), bytes.NewReader(body))
	if err != nil {
		return nil, err
	}
	req.GetBody = nil
	req.Header.Set("Authorization", auth)
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("Accept-Encoding", "identity")
	resp, err := b.transport.RoundTrip(req)
	if err != nil {
		return nil, errors.New("service unavailable")
	}
	defer resp.Body.Close()
	if resp.StatusCode < 200 || resp.StatusCode >= 300 {
		return nil, errors.New("service response rejected")
	}
	raw, err := io.ReadAll(io.LimitReader(resp.Body, (1<<20)+1))
	if err != nil || len(raw) > 1<<20 {
		return nil, errors.New("service response unavailable")
	}
	var value map[string]any
	if json.Unmarshal(raw, &value) != nil || value == nil {
		return nil, errors.New("service response invalid")
	}
	if code, ok := value["code"]; ok && code != float64(0) && code != float64(200) {
		return nil, errors.New("service response rejected")
	}
	if data, ok := value["data"].(map[string]any); ok {
		return data, nil
	}
	return value, nil
}

type material struct {
	field string
	index int
	url   string
	kind  string
}

func materials(body map[string]any) ([]material, error) {
	fields := map[string]string{"reference_images": "Image", "reference_videos": "Video", "reference_audios": "Audio", "first_image": "Image", "last_image": "Image"}
	var result []material
	for _, field := range []string{"reference_images", "reference_videos", "reference_audios", "first_image", "last_image"} {
		value, ok := body[field]
		if !ok {
			continue
		}
		values, ok := value.([]any)
		if !ok {
			return nil, errors.New("invalid media")
		}
		limit := 3
		if fields[field] == "Image" {
			limit = 9
		}
		if field == "first_image" || field == "last_image" {
			limit = 1
		}
		if len(values) > limit {
			return nil, errors.New("too many media")
		}
		for index, value := range values {
			raw, ok := value.(string)
			if !ok || len(raw) > 8192 || strings.ContainsAny(raw, " \t\r\n") {
				return nil, errors.New("invalid media URL")
			}
			u, err := url.Parse(raw)
			if err != nil || u.Scheme != "https" || u.Hostname() == "" || u.User != nil || u.Fragment != "" || strings.EqualFold(u.Hostname(), "localhost") || net.ParseIP(u.Hostname()) != nil {
				return nil, errors.New("invalid media URL")
			}
			result = append(result, material{field, index, raw, fields[field]})
		}
	}
	if len(result) > 12 {
		return nil, errors.New("too many media")
	}
	return result, nil
}
func (b *boundary) prepare(ctx context.Context, body map[string]any, auth, path string, rec *receipt) error {
	media, err := materials(body)
	if err != nil {
		return err
	}
	family := families[body["model"].(string)]
	for _, item := range media {
		key := hash(item.kind + "\x00" + item.url)
		id := rec.Assets[key]
		if id == "" {
			payload, err := json.Marshal(map[string]string{"assetType": item.kind, "url": item.url, "model": family})
			if err != nil {
				return err
			}
			response, err := b.request(ctx, "POST", "/asset/seedance2/assetUpload", auth, payload)
			if err != nil {
				return err
			}
			id, _ = response["assetId"].(string)
			if !assetID.MatchString(id) {
				return errors.New("invalid material response")
			}
			rec.Assets[key] = id
			if err = b.persist(path, rec); err != nil {
				return err
			}
		}
		if !assetID.MatchString(id) {
			return errors.New("invalid saved material")
		}
	}
	pending := make(map[string]bool)
	for _, item := range media {
		pending[rec.Assets[hash(item.kind+"\x00"+item.url)]] = true
	}
	for len(pending) > 0 {
		for id := range pending {
			payload, _ := json.Marshal(map[string]string{"assetId": id})
			response, err := b.request(ctx, "POST", "/asset/seedance2/assetDetail", auth, payload)
			if err != nil {
				return err
			}
			if responseID, ok := response["assetId"].(string); ok && responseID != id {
				return errors.New("material identity mismatch")
			}
			switch response["status"] {
			case "ACTIVE":
				delete(pending, id)
			case "NONE", "UPLOADING", "PROCESSING":
			default:
				return errors.New("material audit failed")
			}
		}
		if len(pending) > 0 {
			timer := time.NewTimer(3 * time.Second)
			select {
			case <-ctx.Done():
				timer.Stop()
				return ctx.Err()
			case <-timer.C:
			}
		}
	}
	for _, item := range media {
		body[item.field].([]any)[item.index] = "assetId://" + rec.Assets[hash(item.kind+"\x00"+item.url)]
	}
	return nil
}
func validRequest(body map[string]any) bool {
	model, ok := body["model"].(string)
	if !ok || families[model] == "" {
		return false
	}
	duration, ok := body["duration"].(float64)
	if !ok {
		return false
	}
	max := float64(15)
	if model == "sd_2.5_discount_v1" {
		max = 30
	}
	if duration != -1 && (duration < 4 || duration > max || duration != float64(int(duration))) {
		return false
	}
	resolution, ok := body["resolution"].(string)
	if !ok || resolution != "480p" && resolution != "720p" && resolution != "1080p" {
		return false
	}
	if (model == "sd_2.0_mini_discount" || model == "sd_2.0_fast_discount") && resolution == "1080p" {
		return false
	}
	ratio, ok := body["aspect_ratio"].(string)
	if !ok || !strings.Contains("|16:9|9:16|1:1|4:3|3:4|21:9|adaptive|", "|"+ratio+"|") {
		return false
	}
	prompt, ok := body["prompt"].(string)
	if !ok || prompt == "" || len(prompt) > 20000 {
		return false
	}
	allowed := map[string]bool{"model": true, "prompt": true, "duration": true, "resolution": true, "aspect_ratio": true, "generate_audio": true, "return_last_frame": true, "output_format": true, "seed": true, "omni_reference_task_type": true, "reference_images": true, "reference_videos": true, "reference_audios": true, "first_image": true, "last_image": true}
	for key := range body {
		if !allowed[key] {
			return false
		}
	}
	if v, ok := body["omni_reference_task_type"]; ok && v != "reference" {
		return false
	}
	if v, ok := body["output_format"]; ok && v != "mp4" {
		return false
	}
	return true
}
func (b *boundary) submit(w http.ResponseWriter, r *http.Request, auth string) {
	id := r.Header.Get("X-Video-Submit-ID")
	if !internalID.MatchString(id) {
		fail(w, "video_submit_configuration")
		return
	}
	raw, err := io.ReadAll(io.LimitReader(r.Body, (1<<20)+1))
	var body map[string]any
	if err != nil || len(raw) > 1<<20 || json.Unmarshal(raw, &body) != nil || !validRequest(body) {
		fail(w, "video_request_invalid")
		return
	}
	if _, err := materials(body); err != nil {
		fail(w, "video_request_invalid")
		return
	}
	key := hash(auth + "\x00" + id)
	b.mu.Lock()
	busy := b.busy[key] || len(b.busy) >= 32
	if !busy {
		b.busy[key] = true
	}
	b.mu.Unlock()
	if busy {
		fail(w, "video_submit_busy")
		return
	}
	defer func() { b.mu.Lock(); delete(b.busy, key); b.mu.Unlock() }()
	if os.MkdirAll(b.directory, 0700) != nil {
		fail(w, "video_receipt_unavailable")
		return
	}
	path := filepath.Join(b.directory, key+".json")
	rec := receipt{Version: 2, Digest: hash(string(raw)), Phase: "staged", Assets: make(map[string]string)}
	saved, err := os.ReadFile(path)
	if err == nil {
		if json.Unmarshal(saved, &rec) != nil || rec.Version != 2 || rec.Digest != hash(string(raw)) {
			fail(w, "video_submit_uncertain")
			return
		}
		respond(w, 200, map[string]string{"id": id, "status": "queued"})
		return
	} else if !os.IsNotExist(err) {
		fail(w, "video_receipt_unavailable")
		return
	}
	aead, err := receiptCipher(auth)
	if err != nil {
		fail(w, "video_receipt_unavailable")
		return
	}
	nonce := make([]byte, aead.NonceSize())
	if _, err = rand.Read(nonce); err != nil {
		fail(w, "video_receipt_unavailable")
		return
	}
	rec.Payload = base64.RawStdEncoding.EncodeToString(aead.Seal(nonce, nonce, raw, []byte(key)))
	if b.persist(path, &rec) != nil {
		fail(w, "video_receipt_unavailable")
		return
	}
	respond(w, 200, map[string]string{"id": id, "status": "queued"})
}

// The host can only poll after it has persisted its task and reservation. This
// is the commit boundary; client cancellation during POST can no longer orphan
// a paid generation. Workers are bounded by busy and the preparation deadline.
func (b *boundary) commit(auth, key, path string, rec receipt) {
	defer func() { b.mu.Lock(); delete(b.busy, key); b.mu.Unlock() }()
	aead, err := receiptCipher(auth)
	sealed, decodeErr := base64.RawStdEncoding.DecodeString(rec.Payload)
	if err != nil || decodeErr != nil || len(sealed) < aead.NonceSize() {
		return
	}
	raw, err := aead.Open(nil, sealed[:aead.NonceSize()], sealed[aead.NonceSize():], []byte(key))
	var body map[string]any
	if err != nil || json.Unmarshal(raw, &body) != nil || !validRequest(body) {
		return
	}
	if rec.Assets == nil {
		rec.Assets = make(map[string]string)
	}
	ctx, cancel := context.WithTimeout(context.Background(), 90*time.Second)
	defer cancel()
	err = b.prepare(ctx, body, auth, path, &rec)
	if err != nil {
		rec.Phase = "failed"
		rec.Payload = ""
		if b.persist(path, &rec) != nil {
			log.Print("material preparation receipt unavailable; no video submitted")
		}
		return
	}
	rec.Phase = "submitting"
	if b.persist(path, &rec) != nil {
		return
	}
	prepared, err := json.Marshal(body)
	if err != nil {
		return
	}
	// A lost response cannot be retried safely without vendor idempotency.
	// The durable host task and reservation remain available for reconciliation.
	submitContext, stop := context.WithTimeout(context.Background(), 90*time.Second)
	defer stop()
	result, err := b.request(submitContext, "POST", "/v2/model-center/tasks", auth, prepared)
	taskID, _ := result["id"].(string)
	if err != nil || !internalID.MatchString(taskID) {
		rec.Phase = "uncertain"
		rec.Payload = ""
		if b.persist(path, &rec) != nil {
			log.Print("video reconciliation receipt unavailable")
		}
		return
	}
	rec.Phase = "succeeded"
	rec.TaskID = taskID
	rec.Payload = ""
	if b.persist(path, &rec) != nil {
		log.Print("video acceptance receipt unavailable; reconciliation required")
		return
	}
}
func (b *boundary) query(w http.ResponseWriter, r *http.Request, auth, id string) {
	if !internalID.MatchString(id) {
		fail(w, "video_task_invalid")
		return
	}
	key := hash(auth + "\x00" + id)
	path := filepath.Join(b.directory, key+".json")
	b.mu.Lock()
	raw, err := os.ReadFile(path)
	var rec receipt
	if err != nil || json.Unmarshal(raw, &rec) != nil || rec.Version != 2 {
		b.mu.Unlock()
		respond(w, 404, map[string]string{"status": "unavailable"})
		return
	}
	busy := b.busy[key]
	if (rec.Phase == "staged" || rec.Phase == "preparing") && !busy && len(b.busy) < 32 {
		b.busy[key] = true
		busy = true
		go b.commit(auth, key, path, rec)
	}
	b.mu.Unlock()
	switch rec.Phase {
	case "staged", "preparing":
		respond(w, 200, map[string]string{"id": id, "status": "queued"})
		return
	case "submitting":
		if busy {
			respond(w, 200, map[string]string{"id": id, "status": "processing"})
			return
		}
		fallthrough
	case "uncertain":
		respond(w, 200, map[string]any{"id": id, "status": "processing", "reconciliation_required": true})
		return
	case "failed":
		respond(w, 200, map[string]string{"id": id, "status": "failed"})
		return
	case "succeeded":
		if !internalID.MatchString(rec.TaskID) {
			fail(w, "video_receipt_unavailable")
			return
		}
	default:
		fail(w, "video_receipt_unavailable")
		return
	}
	ctx, cancel := context.WithTimeout(r.Context(), 25*time.Second)
	defer cancel()
	result, err := b.request(ctx, "GET", "/v2/model-center/tasks/"+url.PathEscape(rec.TaskID), auth, nil)
	if err != nil {
		respond(w, 502, map[string]any{"error": map[string]string{"code": "video_query_unavailable", "message": safeMessage}})
		return
	}
	out := map[string]any{}
	out["id"] = id
	// Still an INTERNAL response. Only artifact resolution sees its media URL;
	// the task plugin and host project every public response separately.
	// upstream_url (the vendor's official media link) is forwarded solely so the
	// host can keep it in the task snapshot shown to administrators; every public
	// task projection omits that snapshot.
	for _, key := range []string{"status", "video_url", "result_url", "upstream_url", "usage", "usage.total_tokens", "totalTokens"} {
		if value, ok := result[key]; ok {
			out[key] = value
		}
	}
	if official, ok := result["officialResult"].(map[string]any); ok {
		if usage, ok := official["usage"].(map[string]any); ok {
			out["officialResult"] = map[string]any{"usage": usage}
		}
	}
	respond(w, 200, out)
}
func (b *boundary) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	if r.Method == "GET" && r.URL.Path == "/health" {
		respond(w, 200, map[string]bool{"ready": true})
		return
	}
	auth := r.Header.Get("Authorization")
	if !strings.HasPrefix(auth, "Bearer ") || len(auth) < 8 || len(auth) > 8192 || r.URL.RawQuery != "" {
		fail(w, "video_configuration_invalid")
		return
	}
	if r.Method == "POST" && r.URL.Path == "/internal/v1/videos" {
		b.submit(w, r, auth)
		return
	}
	if r.Method == "GET" && strings.HasPrefix(r.URL.Path, "/internal/v1/videos/") {
		b.query(w, r, auth, strings.TrimPrefix(r.URL.Path, "/internal/v1/videos/"))
		return
	}
	http.NotFound(w, r)
}

// Operator-only offline recovery. The worker must be stopped first; a digest
// check prevents resolving a different receipt. No bearer key is needed and no
// supplier URL or message is accepted. A recovered ID is checked by normal poll.
func reconcileReceipt(path, digest, taskID string, notCreated bool) error {
	raw, err := os.ReadFile(path)
	var rec receipt
	if err != nil || json.Unmarshal(raw, &rec) != nil || rec.Version != 2 || digest == "" || rec.Digest != digest || (rec.Phase != "uncertain" && rec.Phase != "submitting") {
		return errors.New("receipt cannot be reconciled")
	}
	if notCreated == (taskID != "") || taskID != "" && !internalID.MatchString(taskID) {
		return errors.New("select one confirmed reconciliation outcome")
	}
	if notCreated {
		rec.Phase = "failed"
	} else {
		rec.Phase = "succeeded"
		rec.TaskID = taskID
	}
	rec.Payload = ""
	rec.ReconciledAt = time.Now().Unix()
	return saveReceipt(path, &rec)
}

func main() {
	resolvePath := flag.String("reconcile-receipt", "", "restricted receipt path; stop boundary before recovery")
	digest := flag.String("expected-digest", "", "receipt digest from restricted diagnostic")
	providerTask := flag.String("confirmed-task", "", "confirmed provider task ID")
	notCreated := flag.Bool("confirmed-not-created", false, "operator confirmed no paid task exists")
	flag.Parse()
	directory := "/app/state"
	if *resolvePath != "" {
		directory = filepath.Dir(*resolvePath)
	}
	release, err := lockStore(directory)
	if err != nil {
		log.Fatal("video receipt store already owned or unavailable")
	}
	defer release()
	if *resolvePath != "" {
		if err := reconcileReceipt(*resolvePath, *digest, *providerTask, *notCreated); err != nil {
			log.Fatal("video reconciliation rejected")
		}
		log.Print("video receipt reconciled; resume normal task polling")
		return
	}
	raw, err := os.ReadFile("/app/config.json")
	var config struct {
		Upstream string `json:"upstream"`
	}
	if err != nil || json.Unmarshal(raw, &config) != nil {
		log.Fatal("video boundary configuration unavailable")
	}
	target, err := url.Parse(config.Upstream)
	if err != nil || target.Scheme != "https" || target.Hostname() == "" || target.User != nil || target.RawQuery != "" || target.Fragment != "" {
		log.Fatal("video boundary configuration invalid")
	}
	transport := &http.Transport{Proxy: nil, DialContext: (&net.Dialer{Timeout: 15 * time.Second, KeepAlive: 30 * time.Second}).DialContext, TLSHandshakeTimeout: 15 * time.Second, ResponseHeaderTimeout: 90 * time.Second, IdleConnTimeout: 60 * time.Second, MaxIdleConns: 32, MaxIdleConnsPerHost: 16, ForceAttemptHTTP2: true}
	server := &http.Server{Addr: ":8080", Handler: newBoundary(target, transport, "/app/state"), ReadHeaderTimeout: 10 * time.Second, ReadTimeout: 35 * time.Second, WriteTimeout: 200 * time.Second, IdleTimeout: 60 * time.Second, MaxHeaderBytes: 1 << 20, ErrorLog: log.New(io.Discard, "", 0)}
	done := make(chan os.Signal, 1)
	signal.Notify(done, syscall.SIGINT, syscall.SIGTERM)
	go func() {
		<-done
		ctx, cancel := context.WithTimeout(context.Background(), 15*time.Second)
		defer cancel()
		server.Shutdown(ctx)
	}()
	if err := server.ListenAndServe(); err != nil && !errors.Is(err, http.ErrServerClosed) {
		log.Fatal("video boundary listener unavailable")
	}
}
