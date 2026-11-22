package controller

import (
	"encoding/json"
	"errors"
	"io"
	"mime"
	"mime/multipart"
	"net/http"
	"net/http/httptest"
	"net/url"
	"strings"
	"testing"

	"github.com/QuantumNous/new-api/common"
	"github.com/QuantumNous/new-api/constant"
	"github.com/QuantumNous/new-api/dto"
	"github.com/QuantumNous/new-api/middleware"
	"github.com/QuantumNous/new-api/model"
	pluginruntime "github.com/QuantumNous/new-api/pkg/jsplugin"
	"github.com/QuantumNous/new-api/plugins"
	"github.com/QuantumNous/new-api/relay"
	relaychannel "github.com/QuantumNous/new-api/relay/channel"
	taskjsplugin "github.com/QuantumNous/new-api/relay/channel/task/jsplugin"
	relaycommon "github.com/QuantumNous/new-api/relay/common"
	relayconstant "github.com/QuantumNous/new-api/relay/constant"
	"github.com/QuantumNous/new-api/service"
	"github.com/QuantumNous/new-api/setting"
	"github.com/QuantumNous/new-api/setting/config"
	"github.com/QuantumNous/new-api/setting/ratio_setting"
	"github.com/QuantumNous/new-api/setting/system_setting"
	"github.com/gin-gonic/gin"
	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
	"gorm.io/gorm"
)

func TestLegacyMediaPublicTaskSummary(t *testing.T) {
	for _, platform := range []constant.TaskPlatform{constant.TaskPlatformSuno, "sunoapi", "61", constant.TaskPlatformMidjourney, "alibaba", "jimeng", "document-parser", "custom-plugin"} {
		t.Run(string(platform), func(t *testing.T) {
			task := setupGenericTaskTest(t)
			task.Platform, task.Status = platform, model.TaskStatusFailure
			if platform == "61" {
				task.PrivateData.Execution = &model.TaskExecutionSnapshot{TaskPlugin: &model.TaskPluginSnapshot{Key: "sunoapi", APIVersion: 1}}
			}
			task.FailReason = "private-provider.invalid rejected"
			task.Properties = model.Properties{Input: "user prompt", OriginModelName: "audio-N99", UpstreamModelName: "private-provider.invalid"}
			require.NoError(t, model.DB.Save(task).Error)
			public := tasksToDto([]*model.Task{task}, false, common.RoleCommonUser)[0]
			raw, err := common.Marshal(public)
			require.NoError(t, err)
			assert.NotContains(t, string(raw), "private-provider.invalid")
			assert.Contains(t, string(raw), "user prompt")
			assert.Equal(t, "Task failed", public.FailReason)
			admin := tasksToDto([]*model.Task{task}, false, common.RoleAdminUser)[0]
			assert.Equal(t, task.FailReason, admin.FailReason)
			assert.Equal(t, task.Properties, admin.Properties)
			w := httptest.NewRecorder()
			c, _ := gin.CreateTestContext(w)
			c.Set("id", task.UserId)
			c.Params = gin.Params{{Key: "key", Value: task.TaskID}}
			c.Request = httptest.NewRequest(http.MethodGet, "/v1/tasks/"+task.TaskID, nil)
			GetTask(c)
			assert.Equal(t, 200, w.Code)
			assert.NotContains(t, w.Body.String(), "private-provider.invalid")
			assert.Contains(t, w.Body.String(), "Task failed")
		})
	}
}

func TestLegacyMediaPluginPublicEndpoints(t *testing.T) {
	for _, tc := range []struct {
		platform string
		action   string
	}{
		{"sunoapi", "MUSIC"},
		{"sunoapi", "LYRICS"},
		{"alibaba", "text_to_image"},
		{"jimeng", "text_to_image"},
		{"document-parser", "PARSE"},
		{"custom-plugin", "CUSTOM"},
	} {
		for _, status := range []model.TaskStatus{model.TaskStatusSuccess, model.TaskStatusFailure, model.TaskStatusInProgress} {
			t.Run(tc.platform+"/"+tc.action+"/"+string(status), func(t *testing.T) {
				task := setupGenericTaskTest(t)
				selected, _ := gin.CreateTestContext(httptest.NewRecorder())
				selected.Set("task_plugin_key", tc.platform)
				task.Platform = relay.GetTaskPlatform(selected)
				task.Action, task.Status = tc.action, status
				task.Properties = model.Properties{Input: "user prompt", OriginModelName: "music-N99", UpstreamModelName: "private-provider.invalid-model"}
				task.FailReason = "https://private-provider.invalid/error: upstream rejected"
				task.SetData([]map[string]any{{"id": "clip-1", "audio_url": "https://private-provider.invalid/song.mp3"}})
				require.NoError(t, model.DB.Save(task).Error)
				wantFailure := ""
				if status == model.TaskStatusFailure {
					wantFailure = "Task failed"
				}
				list := httptest.NewRecorder()
				c, _ := gin.CreateTestContext(list)
				c.Set("id", task.UserId)
				c.Request = httptest.NewRequest("GET", "/api/task/self", nil)
				GetUserTask(c)
				require.Equal(t, 200, list.Code)
				assert.NotContains(t, list.Body.String(), "private-provider.invalid")
				var result struct {
					Data struct {
						Items []struct {
							TaskID     string           `json:"task_id"`
							Status     model.TaskStatus `json:"status"`
							FailReason string           `json:"fail_reason"`
							ResultURL  string           `json:"result_url"`
							ChannelID  int              `json:"channel_id"`
							Data       json.RawMessage  `json:"data"`
							Properties model.Properties `json:"properties"`
						} `json:"items"`
					} `json:"data"`
				}
				require.NoError(t, common.Unmarshal(list.Body.Bytes(), &result))
				require.Len(t, result.Data.Items, 1)
				view := result.Data.Items[0]
				assert.Equal(t, task.TaskID, view.TaskID)
				assert.Equal(t, status, view.Status)
				assert.Equal(t, wantFailure, view.FailReason)
				assert.Empty(t, view.ResultURL)
				assert.Zero(t, view.ChannelID)
				assert.Equal(t, "null", string(view.Data))
				assert.Empty(t, view.Properties.UpstreamModelName)
				assert.Equal(t, "music-N99", view.Properties.OriginModelName)
				assert.Equal(t, "user prompt", view.Properties.Input)
				detail := httptest.NewRecorder()
				ctx, _ := gin.CreateTestContext(detail)
				ctx.Set("id", task.UserId)
				ctx.Params = gin.Params{{Key: "key", Value: task.TaskID}}
				ctx.Request = httptest.NewRequest("GET", "/v1/tasks/"+task.TaskID, nil)
				GetTask(ctx)
				require.Equal(t, 200, detail.Code)
				assert.NotContains(t, detail.Body.String(), "private-provider.invalid")
				var fetched struct {
					FailReason string `json:"fail_reason"`
					TaskID     string `json:"task_id"`
				}
				require.NoError(t, common.Unmarshal(detail.Body.Bytes(), &fetched))
				assert.Equal(t, wantFailure, fetched.FailReason)
				assert.Equal(t, task.TaskID, fetched.TaskID)
				admin := tasksToDto([]*model.Task{task}, false, common.RoleAdminUser)[0]
				assert.Equal(t, task.Properties, admin.Properties)
				if status != model.TaskStatusSuccess {
					assert.Equal(t, task.FailReason, admin.FailReason)
				}
				assert.Equal(t, task.Data, admin.Data)
				stored, found, err := model.GetByTaskId(task.UserId, task.TaskID)
				require.NoError(t, err)
				require.True(t, found)
				assert.Equal(t, task.Data, stored.Data)
				assert.Equal(t, task.Properties, stored.Properties)
				assert.Equal(t, task.FailReason, stored.FailReason)
			})
		}
	}
}

func TestLegacyMediaInlineImageTaskHidesMappedModel(t *testing.T) {
	setupGenericTaskTest(t)
	// This privacy fixture must not add hot performance buckets to later tests.
	previousMetrics := config.GlobalConfig.ExportAllConfigs()["perf_metrics_setting.enabled"]
	require.NoError(t, config.GlobalConfig.LoadFromDB(map[string]string{"perf_metrics_setting.enabled": "false"}))
	t.Cleanup(func() {
		require.NoError(t, config.GlobalConfig.LoadFromDB(map[string]string{"perf_metrics_setting.enabled": previousMetrics}))
	})
	previousLog := common.LogConsumeEnabled
	common.LogConsumeEnabled = false
	t.Cleanup(func() { common.LogConsumeEnabled = previousLog })
	source, err := plugins.Source("alibaba")
	require.NoError(t, err)
	plugin, err := pluginruntime.NewRegistry().RegisterFactory(source, pluginruntime.Options{Key: "alibaba"})
	require.NoError(t, err)
	events := []string{}
	info := taskSubmissionRelayInfo(&taskSubmissionTestBilling{events: &events})
	info.UserId = 7
	info.OriginModelName, info.UpstreamModelName = "picture-N99", "qwen-image-3.0-pro"
	info.ChannelBaseUrl = "https://provider.example"
	c, _ := newImageProtocolTestContext("")
	pinned := pluginruntime.PinnedEndpoint{Plugin: plugin, Model: info.OriginModelName, Protocol: pluginruntime.ProtocolOpenAIImage}
	c.Set("resolved_task_model", pinned.Model)
	c.Set(pluginruntime.ContextKeyPinnedEndpoint, pinned)
	value := map[string]any{"model": pinned.Model, "prompt": "a cat", "n": 1}
	raw, err := common.Marshal(value)
	require.NoError(t, err)
	c.Set(pluginruntime.ContextKeyProtocolRequest, pluginruntime.ProtocolRequestContext{
		RouteRequestContext: pluginruntime.RouteRequestContext{Body: map[string]any{"kind": "json", "value": value}, BodyText: raw},
		Protocol:            pluginruntime.ProtocolOpenAIImage, Operation: "generate", Model: pinned.Model,
	})
	adaptor := taskjsplugin.New(plugin)
	adaptor.Init(info)
	require.Nil(t, adaptor.ValidateRequestAndSetAction(c, info))
	_, err = adaptor.BuildRequestBody(c, info)
	require.NoError(t, err)
	body := `{"request_id":"request_image","output":{"choices":[{"message":{"content":[{"image":"https://cdn.example/image.png"}]}}]},"usage":{"output_image_count":1}}`
	parsed, taskErr := adaptor.ParseResponse(c, &http.Response{StatusCode: 200, Header: http.Header{"Content-Type": {"application/json"}}, Body: io.NopCloser(strings.NewReader(body))}, info)
	require.Nil(t, taskErr)
	require.NotNil(t, parsed.Immediate)
	outcome, taskErr := executeTaskSubmissionWith(c, info, func(*gin.Context, *relaycommon.RelayInfo) (*relay.TaskSubmitResult, *dto.TaskError) {
		return &relay.TaskSubmitResult{Platform: "alibaba", UpstreamTaskID: parsed.UpstreamTaskID, TaskData: parsed.TaskData, Immediate: parsed.Immediate}, nil
	})
	require.Nil(t, taskErr)
	require.NotNil(t, outcome)
	stored, found, err := model.GetByTaskId(info.UserId, info.PublicTaskID)
	require.NoError(t, err)
	require.True(t, found)
	assert.Equal(t, model.TaskStatus(model.TaskStatusSuccess), stored.Status)
	assert.True(t, stored.PrivateData.ResultDiscarded)
	assert.Empty(t, stored.Data)
	assert.Equal(t, info.UpstreamModelName, stored.Properties.UpstreamModelName)
	listed := httptest.NewRecorder()
	ctx, _ := gin.CreateTestContext(listed)
	ctx.Set("id", info.UserId)
	ctx.Request = httptest.NewRequest("GET", "/api/task/self?task_id="+info.PublicTaskID, nil)
	GetUserTask(ctx)
	require.Equal(t, 200, listed.Code)
	assert.NotContains(t, listed.Body.String(), info.UpstreamModelName)
	assert.Contains(t, listed.Body.String(), info.OriginModelName)
	assert.Contains(t, listed.Body.String(), `"result_discarded":true`)
	admin := tasksToDto([]*model.Task{stored}, false, common.RoleAdminUser)[0]
	assert.Equal(t, stored.Properties, admin.Properties)
}

func TestLegacyMediaSunoPluginArtifactsStillDeliver(t *testing.T) {
	task := setupGenericTaskTest(t)
	allowPrivateTaskMediaTest(t)
	secret, address := common.CryptoSecret, system_setting.ServerAddress
	common.CryptoSecret, system_setting.ServerAddress = "suno-plugin-test-secret", "https://gateway.invalid"
	t.Cleanup(func() { common.CryptoSecret, system_setting.ServerAddress = secret, address })
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		assert.Empty(t, r.Header.Get("Authorization"))
		assert.Empty(t, r.Header.Get("Cookie"))
		assert.Equal(t, "bytes=0-3", r.Header.Get("Range"))
		w.Header().Set("Content-Type", "audio/mpeg")
		w.Header().Set("Content-Range", "bytes 0-3/10")
		w.Header().Set("Content-Length", "4")
		w.WriteHeader(206)
		if r.Method != "HEAD" {
			_, _ = w.Write([]byte("data"))
		}
	}))
	defer upstream.Close()
	task.Platform, task.Action = "sunoapi", "MUSIC"
	task.PrivateData.Execution = &model.TaskExecutionSnapshot{TaskPlugin: &model.TaskPluginSnapshot{Key: "sunoapi", Name: "Suno", Version: "1.0.0", APIVersion: 1}}
	task.SetData([]map[string]any{{"id": "clip-1", "title": "Song", "audio_url": upstream.URL + "/private-provider.invalid.mp3", "image_url": upstream.URL + "/private-provider.invalid.png"}})
	require.NoError(t, model.DB.Save(task).Error)
	out := httptest.NewRecorder()
	c, _ := gin.CreateTestContext(out)
	c.Set("id", task.UserId)
	c.Params = gin.Params{{Key: "key", Value: task.TaskID}}
	c.Request = httptest.NewRequest("GET", "/v1/tasks/"+task.TaskID+"/artifacts", nil)
	GetTaskArtifacts(c)
	require.Equal(t, 200, out.Code)
	assert.NotContains(t, out.Body.String(), "private-provider.invalid")
	var result struct {
		Artifacts []taskArtifactResponse `json:"artifacts"`
	}
	require.NoError(t, common.Unmarshal(out.Body.Bytes(), &result))
	require.Len(t, result.Artifacts, 2)
	for _, artifact := range result.Artifacts {
		local, err := url.Parse(artifact.ContentURL)
		require.NoError(t, err)
		assert.Equal(t, "gateway.invalid", local.Host)
		require.True(t, service.VerifyTaskArtifactAccess(local.Query().Get(service.TaskArtifactAccessQueryParameter), task.TaskID, artifact.Key))
		for _, method := range []string{"GET", "HEAD"} {
			media := httptest.NewRecorder()
			ctx, _ := gin.CreateTestContext(media)
			ctx.Set("id", task.UserId)
			ctx.Params = gin.Params{{Key: "key", Value: task.TaskID}, {Key: "artifact_key", Value: artifact.Key}}
			ctx.Request = httptest.NewRequest(method, local.RequestURI(), nil)
			ctx.Request.Header.Set("Range", "bytes=0-3")
			ctx.Request.Header.Set("Cookie", "caller=private")
			ctx.Request.Header.Set("Authorization", "Bearer caller-private")
			TaskArtifactContent(ctx)
			require.Equal(t, 206, media.Code, media.Body.String())
			assert.Equal(t, "bytes 0-3/10", media.Header().Get("Content-Range"))
			if method == "GET" {
				assert.Equal(t, "data", media.Body.String())
			} else {
				assert.Empty(t, media.Body.String())
			}
		}
	}
}

func TestLegacyMediaSunoLocalPlayback(t *testing.T) {
	for _, encoded := range []bool{false, true} {
		name := "array"
		if encoded {
			name = "encoded array"
		}
		t.Run(name, func(t *testing.T) {
			task := setupGenericTaskTest(t)
			allowPrivateTaskMediaTest(t)
			previousSecret, previousAddress := common.CryptoSecret, system_setting.ServerAddress
			common.CryptoSecret, system_setting.ServerAddress = "legacy-media-test-secret", "https://gateway.invalid"
			t.Cleanup(func() { common.CryptoSecret, system_setting.ServerAddress = previousSecret, previousAddress })
			upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				assert.Empty(t, r.Header.Get("Authorization"))
				assert.Empty(t, r.Header.Get("Cookie"))
				assert.Equal(t, "bytes=0-3", r.Header.Get("Range"))
				w.Header().Set("Content-Range", "bytes 0-3/10")
				w.WriteHeader(206)
				_, _ = w.Write([]byte("data"))
			}))
			defer upstream.Close()
			task.Platform, task.Action = constant.TaskPlatformSuno, "MUSIC"
			clips := []map[string]any{{"id": "clip1", "title": "Song", "audio_url": upstream.URL + "/private-provider.invalid.mp3", "image_url": upstream.URL + "/private-provider.invalid.png", "image_large_url": upstream.URL + "/private-provider.invalid-large.png", "lyric": "private-provider.invalid lyrics", "metadata": map[string]any{"tags": "pop", "duration": 30, "provider": "private-provider.invalid", "url": "https://private-provider.invalid"}}}
			raw, err := common.Marshal(clips)
			require.NoError(t, err)
			if encoded {
				raw, err = common.Marshal(string(raw))
				require.NoError(t, err)
			}
			task.Data = raw
			require.NoError(t, model.DB.Save(task).Error)
			w := httptest.NewRecorder()
			c, _ := gin.CreateTestContext(w)
			c.Set("id", task.UserId)
			c.Set("role", common.RoleCommonUser)
			c.Params = gin.Params{{Key: "task_id", Value: task.TaskID}}
			c.Request = httptest.NewRequest(http.MethodGet, "/api/task/"+task.TaskID+"/artifacts", nil)
			GetDashboardTaskArtifacts(c)
			require.Equal(t, 200, w.Code)
			assert.NotContains(t, w.Body.String(), "private-provider.invalid")
			var result struct {
				Data struct {
					Clips []map[string]any `json:"legacy_audio_clips"`
				} `json:"data"`
			}
			require.NoError(t, common.Unmarshal(w.Body.Bytes(), &result))
			require.Len(t, result.Data.Clips, 1)
			clip := result.Data.Clips[0]
			assert.Equal(t, "Song", clip["title"])
			metadata, ok := clip["metadata"].(map[string]any)
			require.True(t, ok)
			assert.Equal(t, "pop", metadata["tags"])
			assert.Equal(t, float64(30), metadata["duration"])
			assert.NotContains(t, metadata, "provider")
			for _, field := range []string{"audio_url", "image_url", "image_large_url"} {
				local, err := url.Parse(clip[field].(string))
				require.NoError(t, err)
				require.Equal(t, "gateway.invalid", local.Host)
				parts := strings.Split(local.Path, "/")
				key := parts[len(parts)-2]
				require.True(t, service.VerifyTaskArtifactAccess(local.Query().Get(service.TaskArtifactAccessQueryParameter), task.TaskID, key))
				for _, method := range []string{http.MethodGet, http.MethodHead} {
					out := httptest.NewRecorder()
					ctx, _ := gin.CreateTestContext(out)
					ctx.Set(middleware.TaskArtifactAccessContextKey, true)
					ctx.Params = gin.Params{{Key: "key", Value: task.TaskID}, {Key: "artifact_key", Value: key}}
					ctx.Request = httptest.NewRequest(method, local.RequestURI(), nil)
					ctx.Request.Header.Set("Range", "bytes=0-3")
					ctx.Request.Header.Set("Cookie", "user=secret")
					TaskArtifactContent(ctx)
					require.Equal(t, 206, out.Code, out.Body.String())
					if method == http.MethodHead {
						assert.Empty(t, out.Body.String())
					} else {
						assert.Equal(t, "data", out.Body.String())
					}
				}
			}
			stored, exists, err := model.GetByTaskId(task.UserId, task.TaskID)
			require.NoError(t, err)
			require.True(t, exists)
			assert.Equal(t, task.Data, stored.Data)
			for _, access := range []struct {
				userID int
				key    string
			}{{task.UserId + 1, "audio-0"}, {task.UserId, "audio-99"}, {task.UserId, "metadata-0"}, {task.UserId, "audio--1"}} {
				out := httptest.NewRecorder()
				ctx, _ := gin.CreateTestContext(out)
				ctx.Set("id", access.userID)
				ctx.Params = gin.Params{{Key: "key", Value: task.TaskID}, {Key: "artifact_key", Value: access.key}}
				ctx.Request = httptest.NewRequest("GET", "/v1/tasks/"+task.TaskID+"/artifacts/"+access.key+"/content", nil)
				TaskArtifactContent(ctx)
				assert.Equal(t, http.StatusNotFound, out.Code)
			}
		})
	}
}

func TestLegacyMediaMidjourneyPublicViews(t *testing.T) {
	task := setupGenericTaskTest(t)
	require.NoError(t, model.DB.AutoMigrate(&model.Midjourney{}))
	previousSecret, previousAddress, previousForward := common.CryptoSecret, system_setting.ServerAddress, setting.MjForwardUrlEnabled
	common.CryptoSecret, system_setting.ServerAddress = "legacy-media-test-secret", "https://gateway.invalid"
	t.Cleanup(func() {
		common.CryptoSecret, system_setting.ServerAddress, setting.MjForwardUrlEnabled = previousSecret, previousAddress, previousForward
	})
	for _, variant := range []struct{ id, videos string }{{"objects", `[{"url":"https://private-provider.invalid/v.mp4"}]`}, {"strings", `["https://private-provider.invalid/v.mp4"]`}} {
		mj := &model.Midjourney{UserId: task.UserId, ChannelId: task.ChannelId, MjId: "mj-" + variant.id, Status: "FAILURE", ImageUrl: "https://private-provider.invalid/i.png", VideoUrl: "https://private-provider.invalid/v.mp4", VideoUrls: variant.videos, FailReason: "private-provider.invalid failed", Properties: `{"finalPrompt":"user prompt","provider":"private-provider.invalid"}`}
		require.NoError(t, model.DB.Create(mj).Error)
		for _, forward := range []bool{false, true} {
			setting.MjForwardUrlEnabled = forward
			w := httptest.NewRecorder()
			c, _ := gin.CreateTestContext(w)
			c.Set("id", task.UserId)
			c.Request = httptest.NewRequest("GET", "/api/mj/self", nil)
			GetUserMidjourney(c)
			require.Equal(t, 200, w.Code)
			assert.NotContains(t, w.Body.String(), "private-provider.invalid")
			var result struct {
				Data struct {
					Items []model.Midjourney `json:"items"`
				} `json:"data"`
			}
			require.NoError(t, common.Unmarshal(w.Body.Bytes(), &result))
			require.NotEmpty(t, result.Data.Items)
			view := result.Data.Items[0]
			assert.Zero(t, view.ChannelId)
			assert.Equal(t, "Task failed", view.FailReason)
			for _, raw := range []string{view.ImageUrl, view.VideoUrl} {
				parsed, err := url.Parse(raw)
				require.NoError(t, err)
				require.Equal(t, "gateway.invalid", parsed.Host)
				access, err := service.OpenRelayImageAccess(strings.TrimPrefix(parsed.Path, "/v1/images/content/"))
				require.NoError(t, err)
				assert.Equal(t, mj.ChannelId, access.ChannelID)
				assert.Contains(t, access.URL, "private-provider.invalid")
			}
			out := httptest.NewRecorder()
			ctx, _ := gin.CreateTestContext(out)
			ctx.Set("id", task.UserId)
			ctx.Params = gin.Params{{Key: "id", Value: mj.MjId}}
			ctx.Request = httptest.NewRequest("GET", "/mj/task/"+mj.MjId+"/fetch", nil)
			require.Nil(t, relay.RelayMidjourneyTask(ctx, relayconstant.RelayModeMidjourneyTaskFetch))
			assert.NotContains(t, out.Body.String(), "private-provider.invalid")
			var apiResult dto.MidjourneyDto
			require.NoError(t, common.Unmarshal(out.Body.Bytes(), &apiResult))
			assert.Equal(t, "Task failed", apiResult.FailReason)
			require.Len(t, apiResult.VideoUrls, 1)
			assert.True(t, strings.HasPrefix(apiResult.VideoUrls[0].Url, "https://gateway.invalid/v1/images/content/"))
			require.NotNil(t, apiResult.Properties)
			assert.Equal(t, "user prompt", apiResult.Properties.FinalPrompt)
		}
		stored := model.GetByMJId(task.UserId, mj.MjId)
		require.NotNil(t, stored)
		assert.Equal(t, mj.VideoUrl, stored.VideoUrl)
		assert.Equal(t, mj.Properties, stored.Properties)
	}
}

func TestLegacyMediaHeadersAndRetryAfter(t *testing.T) {
	task := setupGenericTaskTest(t)
	allowPrivateTaskMediaTest(t)
	var status = 200
	var retry string
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		assert.Equal(t, "bytes=0-3", r.Header.Get("Range"))
		assert.Equal(t, "\"old-validator\"", r.Header.Get("If-Range"))
		w.Header().Set("Content-Disposition", `attachment; filename="private-provider.invalid.mp4"`)
		w.Header().Set("ETag", `"private-provider.invalid/version"`)
		w.Header().Set("Last-Modified", "Mon, 02 Jan 2006 15:04:05 GMT")
		if retry != "" {
			w.Header().Set("Retry-After", retry)
		}
		w.WriteHeader(status)
		if status == 200 {
			_, _ = w.Write([]byte("data"))
		}
	}))
	defer upstream.Close()
	for _, method := range []string{"GET", "HEAD"} {
		w := httptest.NewRecorder()
		c, _ := gin.CreateTestContext(w)
		c.Request = httptest.NewRequest(method, "/content", nil)
		c.Request.Header.Set("Range", "bytes=0-3")
		c.Request.Header.Set("If-Range", `"old-validator"`)
		require.NoError(t, proxyTaskMedia(c, task, &relaychannel.TaskContentRequest{URL: upstream.URL, Method: method, Credentialless: true}))
		assert.Empty(t, w.Header().Get("Content-Disposition"))
		assert.Empty(t, w.Header().Get("ETag"))
		assert.Equal(t, "Mon, 02 Jan 2006 15:04:05 GMT", w.Header().Get("Last-Modified"))
	}
	status = 429
	for _, tc := range []struct{ raw, want string }{{"private-provider.invalid", ""}, {"10", "10"}, {"Mon, 02 Jan 2006 15:04:05 GMT", "Mon, 02 Jan 2006 15:04:05 GMT"}, {"-1", ""}, {"10 private-provider.invalid", ""}} {
		for _, capability := range []bool{false, true} {
			retry = tc.raw
			w := httptest.NewRecorder()
			c, _ := gin.CreateTestContext(w)
			c.Request = httptest.NewRequest("GET", "/content", nil)
			c.Request.Header.Set("Range", "bytes=0-3")
			c.Request.Header.Set("If-Range", `"old-validator"`)
			if capability {
				c.Set(middleware.TaskArtifactAccessContextKey, true)
			}
			err := proxyTaskMedia(c, task, &relaychannel.TaskContentRequest{URL: upstream.URL, Method: "GET", Credentialless: true})
			require.Error(t, err)
			writeTaskMediaProxyError(c, err)
			want := tc.want
			if capability {
				want = ""
			}
			assert.Equal(t, want, w.Header().Get("Retry-After"))
			assert.NotContains(t, w.Body.String(), "private-provider.invalid")
		}
	}
}

func TestLegacyMediaMidjourneyImageError(t *testing.T) {
	task := setupGenericTaskTest(t)
	allowPrivateTaskMediaTest(t)
	require.NoError(t, model.DB.AutoMigrate(&model.Midjourney{}))
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.WriteHeader(403)
		_, _ = w.Write([]byte("private-provider.invalid secret"))
	}))
	defer upstream.Close()
	mj := &model.Midjourney{UserId: task.UserId, ChannelId: task.ChannelId, MjId: "mj-error", ImageUrl: upstream.URL}
	require.NoError(t, model.DB.Create(mj).Error)
	w := httptest.NewRecorder()
	c, _ := gin.CreateTestContext(w)
	c.Params = gin.Params{{Key: "id", Value: mj.MjId}}
	c.Request = httptest.NewRequest("GET", "/mj/image/"+mj.MjId, nil)
	relay.RelayMidjourneyImage(c)
	assert.Equal(t, 403, w.Code)
	assert.NotContains(t, w.Body.String(), "private-provider.invalid")
}

func TestLegacyMediaRangeErrorBody(t *testing.T) {
	task := setupGenericTaskTest(t)
	allowPrivateTaskMediaTest(t)
	contentRange := "bytes */10"
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/xml")
		w.Header().Set("Content-Range", contentRange)
		w.Header().Set("Content-Length", "77")
		w.WriteHeader(416)
		_, _ = w.Write([]byte("<Error>private-provider.invalid/private-bucket</Error>"))
	}))
	defer upstream.Close()
	for _, method := range []string{"GET", "HEAD"} {
		for _, capability := range []bool{false, true} {
			w := httptest.NewRecorder()
			c, _ := gin.CreateTestContext(w)
			if capability {
				c.Set(middleware.TaskArtifactAccessContextKey, true)
			}
			c.Request = httptest.NewRequest(method, "/v1/tasks/task_generic/artifacts/video/content", nil)
			c.Request.Header.Set("Range", "bytes=999-")
			require.NoError(t, proxyTaskMedia(c, task, &relaychannel.TaskContentRequest{URL: upstream.URL, Method: method, Credentialless: true}))
			assert.Equal(t, 416, w.Code)
			assert.Equal(t, "bytes */10", w.Header().Get("Content-Range"))
			assert.Empty(t, w.Body.String())
			assert.Equal(t, "0", w.Header().Get("Content-Length"))
			assert.Empty(t, w.Header().Get("Content-Type"))
		}
	}
	contentRange = "bytes */private-provider.invalid"
	w := httptest.NewRecorder()
	c, _ := gin.CreateTestContext(w)
	c.Request = httptest.NewRequest("GET", "/content", nil)
	require.NoError(t, proxyTaskMedia(c, task, &relaychannel.TaskContentRequest{URL: upstream.URL, Method: "GET", Credentialless: true}))
	assert.Equal(t, 416, w.Code)
	assert.Empty(t, w.Header().Get("Content-Range"))
	assert.Empty(t, w.Body.String())
}

func TestLegacyMediaMidjourneySeedPublicResponse(t *testing.T) {
	task := setupGenericTaskTest(t)
	allowPrivateTaskMediaTest(t)
	require.NoError(t, model.DB.AutoMigrate(&model.Midjourney{}))
	previousSecret, previousAddress := common.CryptoSecret, system_setting.ServerAddress
	common.CryptoSecret, system_setting.ServerAddress = "mj-response-test", "https://gateway.invalid"
	t.Cleanup(func() { common.CryptoSecret, system_setting.ServerAddress = previousSecret, previousAddress })
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		_, _ = w.Write([]byte(`{"code":1,"description":"private-provider.invalid accepted","result":"123456","properties":{"seed":"123456","provider":"private-provider.invalid","imageUrl":"https://private-provider.invalid/image.png"},"debug":"private-provider.invalid"}`))
	}))
	defer upstream.Close()
	require.NoError(t, model.DB.Model(&model.Channel{}).Where("id = ?", task.ChannelId).Update("base_url", upstream.URL).Error)
	require.NoError(t, model.DB.Create(&model.Midjourney{UserId: task.UserId, ChannelId: task.ChannelId, MjId: "seed-test"}).Error)
	w := httptest.NewRecorder()
	c, _ := gin.CreateTestContext(w)
	c.Set("id", task.UserId)
	c.Params = gin.Params{{Key: "id", Value: "seed-test"}}
	c.Request = httptest.NewRequest("GET", "/mj/task/seed-test/image-seed", nil)
	require.Nil(t, relay.RelayMidjourneyTaskImageSeed(c))
	require.Equal(t, 200, w.Code)
	assert.NotContains(t, w.Body.String(), "private-provider.invalid")
	var result dto.MidjourneyResponse
	require.NoError(t, common.Unmarshal(w.Body.Bytes(), &result))
	assert.Equal(t, "123456", result.Result)
}

func TestLegacyMediaMidjourneySubmitProjection(t *testing.T) {
	previousSecret, previousAddress := common.CryptoSecret, system_setting.ServerAddress
	common.CryptoSecret, system_setting.ServerAddress = "mj-submit-test", "https://gateway.invalid"
	t.Cleanup(func() { common.CryptoSecret, system_setting.ServerAddress = previousSecret, previousAddress })
	for _, scheme := range []string{"http", "https", "HTTP", "hTtPs"} {
		t.Run("media-scheme-"+scheme, func(t *testing.T) {
			rawURL := scheme + "://private-provider.invalid/a.png"
			raw, err := common.Marshal(map[string]any{"code": 1, "result": rawURL})
			require.NoError(t, err)
			w := httptest.NewRecorder()
			c, _ := gin.CreateTestContext(w)
			c.Set("channel_id", 1)
			c.Request = httptest.NewRequest("POST", "/mj/submit/imagine", nil)
			require.NoError(t, service.WritePublicMidjourneyResponse(c, 200, raw))
			assert.NotContains(t, w.Body.String(), "private-provider.invalid")
			var result dto.MidjourneyResponse
			require.NoError(t, common.Unmarshal(w.Body.Bytes(), &result))
			u, err := url.Parse(result.Result)
			require.NoError(t, err)
			require.Equal(t, "gateway.invalid", u.Host)
			access, err := service.OpenRelayImageAccess(strings.TrimPrefix(u.Path, "/v1/images/content/"))
			require.NoError(t, err)
			assert.Equal(t, rawURL, access.URL)
		})
	}
	for _, tc := range []struct {
		name, raw, result string
		status, code      int
	}{
		{"accepted", `{"code":1,"description":"private-provider.invalid","result":"task-123","properties":{"discordInstanceId":"private-provider.invalid"},"debug":"private-provider.invalid"}`, "task-123", 200, 1},
		{"existing", `{"code":21,"description":"private-provider.invalid","result":"task-123","properties":{"status":"SUCCESS","imageUrl":"https://private-provider.invalid/i.png","provider":"private-provider.invalid"}}`, "task-123", 200, 21},
		{"queued", `{"code":22,"description":"private-provider.invalid","result":"task-123","properties":{"numberOfQueues":2,"discordInstanceId":"private-provider.invalid"}}`, "task-123", 200, 22},
		{"rejected", `{"code":4,"description":"private-provider.invalid rejected","result":"https://private-provider.invalid/secret","properties":{"imageUrl":"https://private-provider.invalid/i.png"}}`, "", 200, 4},
		{"http error", `{"code":1,"description":"private-provider.invalid rejected","result":"private-provider.invalid"}`, "", 502, 1},
		{"upload", `{"code":1,"description":"private-provider.invalid","result":["https://private-provider.invalid/a.png","https://private-provider.invalid/b.png"]}`, "", 200, 1},
		{"opaque id", `{"code":1,"description":"private-provider.invalid","result":"mj:job:123.abc"}`, "mj:job:123.abc", 200, 1},
	} {
		t.Run(tc.name, func(t *testing.T) {
			w := httptest.NewRecorder()
			c, _ := gin.CreateTestContext(w)
			c.Set("channel_id", 1)
			c.Request = httptest.NewRequest("POST", "/mj/submit/imagine", nil)
			require.NoError(t, service.WritePublicMidjourneyResponse(c, tc.status, []byte(tc.raw)))
			assert.Equal(t, tc.status, w.Code)
			assert.NotContains(t, w.Body.String(), "private-provider.invalid")
			var result struct {
				Code       int            `json:"code"`
				Result     any            `json:"result"`
				Properties map[string]any `json:"properties"`
			}
			require.NoError(t, common.Unmarshal(w.Body.Bytes(), &result))
			assert.Equal(t, tc.code, result.Code)
			if tc.name == "upload" {
				urls, ok := result.Result.([]any)
				require.True(t, ok)
				require.Len(t, urls, 2)
				for _, raw := range urls {
					u, err := url.Parse(raw.(string))
					require.NoError(t, err)
					access, err := service.OpenRelayImageAccess(strings.TrimPrefix(u.Path, "/v1/images/content/"))
					require.NoError(t, err)
					assert.Equal(t, 1, access.ChannelID)
					assert.Contains(t, access.URL, "private-provider.invalid")
				}
			} else {
				assert.Equal(t, tc.result, result.Result)
			}
			if tc.name == "existing" {
				assert.Equal(t, "SUCCESS", result.Properties["status"])
				assert.True(t, strings.HasPrefix(result.Properties["imageUrl"].(string), "https://gateway.invalid/"))
			}
			if tc.name == "queued" {
				assert.Equal(t, float64(2), result.Properties["numberOfQueues"])
			}
		})
	}
}

func TestLegacyMediaMidjourneyRealSubmitBoundary(t *testing.T) {
	for _, tc := range []struct {
		name, raw string
		code      int
	}{
		{"accepted", `{"code":1,"description":"private-provider.invalid accepted","result":"task-accepted","properties":{"discordInstanceId":"private-provider.invalid"}}`, 1},
		{"existing", `{"code":21,"description":"private-provider.invalid exists","result":"task-existing","properties":{"status":"SUCCESS","imageUrl":"https://private-provider.invalid/i.png","discordInstanceId":"private-provider.invalid"}}`, 1},
		{"queued", `{"code":22,"description":"private-provider.invalid queued","result":"task-queued","properties":{"numberOfQueues":2,"discordInstanceId":"private-provider.invalid"}}`, 1},
		{"rejected", `{"code":4,"description":"private-provider.invalid rejected","result":"task-rejected","properties":{"provider":"private-provider.invalid"}}`, 4},
		{"opaque id", `{"code":1,"description":"private-provider.invalid","result":"mj:job:123.abc","properties":null}`, 1},
		{"long id", `{"code":1,"description":"private-provider.invalid","result":"` + strings.Repeat("opaque-id-", 32) + `","properties":null}`, 1},
		{"array properties", `{"code":1,"description":"private-provider.invalid","result":"task-array","properties":["private-provider.invalid"]}`, 1},
		{"string properties", `{"code":1,"description":"private-provider.invalid","result":"task-string","properties":"private-provider.invalid"}`, 1},
		{"number properties", `{"code":1,"description":"private-provider.invalid","result":"task-number","properties":10}`, 1},
	} {
		t.Run(tc.name, func(t *testing.T) {
			task := setupGenericTaskTest(t)
			allowPrivateTaskMediaTest(t)
			require.NoError(t, model.DB.AutoMigrate(&model.Midjourney{}, &model.Token{}, &model.Log{}))
			previousLogDB := model.LOG_DB
			model.LOG_DB = model.DB
			t.Cleanup(func() { model.LOG_DB = previousLogDB })
			secret, address, prices := common.CryptoSecret, system_setting.ServerAddress, ratio_setting.ModelPrice2JSONString()
			common.CryptoSecret, system_setting.ServerAddress = "mj-submit-boundary", "https://gateway.invalid"
			require.NoError(t, ratio_setting.UpdateModelPriceByJSONString(`{"mj_imagine":0}`))
			t.Cleanup(func() {
				common.CryptoSecret, system_setting.ServerAddress = secret, address
				require.NoError(t, ratio_setting.UpdateModelPriceByJSONString(prices))
			})
			upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) { _, _ = w.Write([]byte(tc.raw)) }))
			defer upstream.Close()
			w := httptest.NewRecorder()
			c, _ := gin.CreateTestContext(w)
			c.Set("id", task.UserId)
			c.Set("channel_id", task.ChannelId)
			c.Set("base_url", upstream.URL)
			c.Request = httptest.NewRequest("POST", "/mj/submit/imagine", strings.NewReader(`{"prompt":"hello"}`))
			c.Request.Header.Set("Content-Type", "application/json")
			info := &relaycommon.RelayInfo{UserId: task.UserId, OriginModelName: "mj_imagine", UsingGroup: "default", UserGroup: "default", RelayMode: relayconstant.RelayModeMidjourneyImagine, ChannelMeta: &relaycommon.ChannelMeta{ChannelId: task.ChannelId, ChannelType: constant.ChannelTypeMidjourney}}
			require.Nil(t, relay.RelayMidjourneySubmit(c, info))
			assert.NotContains(t, w.Body.String(), "private-provider.invalid")
			var result dto.MidjourneyResponse
			require.NoError(t, common.Unmarshal(w.Body.Bytes(), &result))
			assert.Equal(t, tc.code, result.Code)
			var original dto.MidjourneyResponse
			require.NoError(t, common.Unmarshal([]byte(tc.raw), &original))
			stored := model.GetByMJId(task.UserId, original.Result)
			require.NotNil(t, stored)
			assert.Equal(t, original.Description, stored.Description)
			assert.Zero(t, stored.Quota)
			if tc.name == "existing" {
				assert.Equal(t, "https://private-provider.invalid/i.png", stored.ImageUrl)
			}
			if tc.code == 1 {
				require.Equal(t, original.Result, result.Result, "accepted task must return its queryable ID")
				query := httptest.NewRecorder()
				ctx, _ := gin.CreateTestContext(query)
				ctx.Set("id", task.UserId)
				ctx.Params = gin.Params{{Key: "id", Value: result.Result}}
				ctx.Request = httptest.NewRequest("GET", "/mj/task/"+url.PathEscape(result.Result)+"/fetch", nil)
				require.Nil(t, relay.RelayMidjourneyTask(ctx, relayconstant.RelayModeMidjourneyTaskFetch))
				var fetched dto.MidjourneyDto
				require.NoError(t, common.Unmarshal(query.Body.Bytes(), &fetched))
				assert.Equal(t, original.Result, fetched.MjId)
			}
		})
	}
}

func TestLegacyMediaDeletedChannelCompatibility(t *testing.T) {
	for _, cache := range []bool{false, true} {
		t.Run(map[bool]string{false: "database", true: "cache-miss"}[cache], func(t *testing.T) {
			task := setupGenericTaskTest(t)
			allowPrivateTaskMediaTest(t)
			require.NoError(t, model.DB.AutoMigrate(&model.Midjourney{}))
			secret, address, cached := common.CryptoSecret, system_setting.ServerAddress, common.MemoryCacheEnabled
			common.CryptoSecret, system_setting.ServerAddress, common.MemoryCacheEnabled = "deleted-channel-test", "https://gateway.invalid", cache
			t.Cleanup(func() {
				common.CryptoSecret, system_setting.ServerAddress, common.MemoryCacheEnabled = secret, address, cached
			})
			requests := 0
			upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				requests++
				assert.Empty(t, r.Header.Get("Authorization"))
				assert.Empty(t, r.Header.Get("Cookie"))
				w.Header().Set("Content-Type", "image/png")
				if r.Method != "HEAD" {
					_, _ = w.Write([]byte("data"))
				}
			}))
			defer upstream.Close()
			// An absent historical channel must be confirmed by the database,
			// including when the cache returns an untyped miss error.
			mj := &model.Midjourney{UserId: task.UserId, ChannelId: 987654321, MjId: "deleted-channel", ImageUrl: upstream.URL, Status: "SUCCESS"}
			require.NoError(t, model.DB.Create(mj).Error)
			view := service.PublicMidjourneyTask(mj)
			u, err := url.Parse(view.ImageUrl)
			require.NoError(t, err)
			for _, method := range []string{"GET", "HEAD"} {
				w := httptest.NewRecorder()
				c, _ := gin.CreateTestContext(w)
				c.Params = gin.Params{{Key: "access", Value: strings.TrimPrefix(u.Path, "/v1/images/content/")}}
				c.Request = httptest.NewRequest(method, u.Path, nil)
				c.Request.Header.Set("Authorization", "Bearer caller-private")
				c.Request.Header.Set("Cookie", "caller=private")
				RelayImageContent(c)
				assert.Equal(t, 200, w.Code, w.Body.String())
				if method == "GET" {
					assert.Equal(t, "data", w.Body.String())
				} else {
					assert.Empty(t, w.Body.String())
				}
			}
			assert.Equal(t, 2, requests)
			for _, tc := range []struct {
				name           string
				credentialless bool
				queryError     bool
				blockPrivate   bool
			}{
				{"credentialed", false, false, false},
				{"database-error", true, true, false},
				{"SSRF-policy", true, false, true},
			} {
				t.Run(tc.name, func(t *testing.T) {
					previousRequests := requests
					if tc.queryError {
						require.NoError(t, model.DB.Callback().Query().Before("gorm:query").Register("legacy_media_lookup_error", func(db *gorm.DB) { db.AddError(errors.New("isolated database unavailable")) }))
						t.Cleanup(func() { _ = model.DB.Callback().Query().Remove("legacy_media_lookup_error") })
					}
					if tc.blockPrivate {
						system_setting.GetFetchSetting().AllowPrivateIp = false
						t.Cleanup(func() { system_setting.GetFetchSetting().AllowPrivateIp = true })
					}
					w := httptest.NewRecorder()
					c, _ := gin.CreateTestContext(w)
					c.Request = httptest.NewRequest("GET", "/content", nil)
					err := proxyTaskMedia(c, &model.Task{ChannelId: mj.ChannelId}, &relaychannel.TaskContentRequest{URL: upstream.URL, Method: "GET", Credentialless: tc.credentialless})
					require.Error(t, err)
					assert.Equal(t, previousRequests, requests, "rejected requests must not reach the upstream")
				})
			}
		})
	}
}

func TestLegacyMediaMidjourneyControllerErrorBoundary(t *testing.T) {
	task := setupGenericTaskTest(t)
	w := httptest.NewRecorder()
	c, _ := gin.CreateTestContext(w)
	c.Set("id", task.UserId)
	c.Set("channel_id", task.ChannelId)
	c.Set("original_model", "private-provider.invalid-unconfigured")
	c.Set("group", "default")
	c.Set("user_group", "default")
	c.Request = httptest.NewRequest("POST", "/mj/submit/imagine", strings.NewReader(`{"prompt":"hello"}`))
	c.Request.Header.Set("Content-Type", "application/json")
	RelayMidjourney(c)
	assert.Equal(t, 400, w.Code)
	assert.NotContains(t, w.Body.String(), "private-provider.invalid")
}

func TestLegacyMediaMidjourneyButtonPrivacyAndActions(t *testing.T) {
	task := setupGenericTaskTest(t)
	require.NoError(t, model.DB.AutoMigrate(&model.Midjourney{}))
	const actionID = "MJ::JOB::upsample::1::opaque-job"
	const buttons = `[{"customId":"MJ::JOB::upsample::1::opaque-job","label":"U1","type":2,"style":2,"provider_url":"https://private-provider.invalid/control","emoji":{"id":"123456789012345678","name":"up","animated":false,"provider_url":"https://private-provider.invalid/icon"}},{"customId":"MJ::JOB::reroll::0::opaque-job","label":"","type":2,"style":"2","emoji":"🔄"}]`
	mj := &model.Midjourney{UserId: task.UserId, ChannelId: task.ChannelId, MjId: "button-privacy", Status: "SUCCESS", Buttons: buttons}
	require.NoError(t, model.DB.Create(mj).Error)
	dashboard := httptest.NewRecorder()
	c, _ := gin.CreateTestContext(dashboard)
	c.Set("id", task.UserId)
	c.Set("role", common.RoleCommonUser)
	c.Request = httptest.NewRequest("GET", "/api/mj/self", nil)
	GetUserMidjourney(c)
	assert.NotContains(t, dashboard.Body.String(), "private-provider.invalid")
	var listed struct {
		Data struct {
			Items []model.Midjourney `json:"items"`
		} `json:"data"`
	}
	require.NoError(t, common.Unmarshal(dashboard.Body.Bytes(), &listed))
	require.Len(t, listed.Data.Items, 1)
	var listedButtons []map[string]any
	require.NoError(t, common.UnmarshalJsonStr(listed.Data.Items[0].Buttons, &listedButtons))
	require.Len(t, listedButtons, 2)
	assert.Equal(t, actionID, listedButtons[0]["customId"])
	assert.Equal(t, "U1", listedButtons[0]["label"])
	assert.Equal(t, map[string]any{"id": "123456789012345678", "name": "up", "animated": false}, listedButtons[0]["emoji"])
	assert.Equal(t, "🔄", listedButtons[1]["emoji"])
	assert.Equal(t, "2", listedButtons[1]["style"])
	query := httptest.NewRecorder()
	ctx, _ := gin.CreateTestContext(query)
	ctx.Set("id", task.UserId)
	ctx.Params = gin.Params{{Key: "id", Value: mj.MjId}}
	ctx.Request = httptest.NewRequest("GET", "/mj/task/"+mj.MjId+"/fetch", nil)
	require.Nil(t, relay.RelayMidjourneyTask(ctx, relayconstant.RelayModeMidjourneyTaskFetch))
	assert.NotContains(t, query.Body.String(), "private-provider.invalid")
	var fetched struct {
		Buttons []dto.ActionButton `json:"buttons"`
	}
	require.NoError(t, common.Unmarshal(query.Body.Bytes(), &fetched))
	require.Len(t, fetched.Buttons, 2)
	assert.Equal(t, actionID, fetched.Buttons[0].CustomId)
	action := &dto.MidjourneyRequest{CustomId: fetched.Buttons[0].CustomId.(string)}
	require.Nil(t, service.CoverPlusActionToNormalAction(action))
	assert.Equal(t, constant.MjActionUpscale, action.Action)
	assert.Equal(t, 1, action.Index)
	stored := model.GetByMJId(task.UserId, mj.MjId)
	require.NotNil(t, stored)
	assert.Equal(t, buttons, stored.Buttons, "public filtering must not alter persisted buttons")
}

func TestLegacyMediaPublicMIMEKeepsMediaDelivery(t *testing.T) {
	task := setupGenericTaskTest(t)
	allowPrivateTaskMediaTest(t)
	require.NoError(t, model.DB.AutoMigrate(&model.Midjourney{}))
	var contentType string
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", contentType)
		if r.Header.Get("Range") != "" {
			w.Header().Set("Content-Range", "bytes 0-3/10")
			w.Header().Set("Accept-Ranges", "bytes")
			w.Header().Set("Content-Length", "4")
			w.WriteHeader(206)
		}
		if r.Method != "HEAD" {
			_, _ = w.Write([]byte("data"))
		}
	}))
	defer upstream.Close()
	mj := &model.Midjourney{UserId: task.UserId, ChannelId: task.ChannelId, MjId: "mime-privacy", ImageUrl: upstream.URL}
	require.NoError(t, model.DB.Create(mj).Error)
	for _, tc := range []struct{ name, raw, want string }{
		{"filename", `image/png; name="private-provider.invalid.png"`, "image/png"},
		{"codecs", `video/mp4; codecs="avc1.42E01E, mp4a.40.2"; provider="private-provider.invalid"`, `video/mp4; codecs="avc1.42E01E, mp4a.40.2"`},
		{"charset", `text/plain; charset=UTF-8; filename="private-provider.invalid.txt"`, "text/plain; charset=utf-8"},
		{"invalid optional", `image/png; name="private-provider.invalid`, "image/png"},
		{"invalid known parameter", `video/mp4; codecs="https://private-provider.invalid"; charset="private-provider.invalid"`, "video/mp4"},
		{"forged codec", `video/mp4; codecs="avc1.private-provider.invalid"`, "video/mp4"},
		{"modern codecs", `video/mp4; codecs="hvc1.1.6.L93.B0, av01.0.08M.08, vp09.00.10.08, opus"`, `video/mp4; codecs="hvc1.1.6.L93.B0, av01.0.08M.08, vp09.00.10.08, opus"`},
	} {
		t.Run(tc.name, func(t *testing.T) {
			contentType = tc.raw
			for _, method := range []string{"GET", "HEAD"} {
				out := httptest.NewRecorder()
				c, _ := gin.CreateTestContext(out)
				c.Request = httptest.NewRequest(method, "/content", nil)
				c.Request.Header.Set("Range", "bytes=0-3")
				require.NoError(t, proxyTaskMedia(c, task, &relaychannel.TaskContentRequest{URL: upstream.URL, Method: method, Credentialless: true}))
				assert.Equal(t, 206, out.Code)
				assert.Equal(t, tc.want, out.Header().Get("Content-Type"))
				assert.Equal(t, "bytes 0-3/10", out.Header().Get("Content-Range"))
				assert.Equal(t, "bytes", out.Header().Get("Accept-Ranges"))
				if method == "GET" {
					assert.Equal(t, "data", out.Body.String())
				} else {
					assert.Empty(t, out.Body.String())
				}
				inline := httptest.NewRecorder()
				ctx, _ := gin.CreateTestContext(inline)
				ctx.Request = httptest.NewRequest(method, "/inline", nil)
				require.NoError(t, writeTaskMediaBase64(ctx, tc.raw, "ZGF0YQ=="))
				assert.Equal(t, tc.want, inline.Header().Get("Content-Type"))
				assert.Equal(t, "4", inline.Header().Get("Content-Length"))
				if method == "GET" {
					assert.Equal(t, "data", inline.Body.String())
				} else {
					assert.Empty(t, inline.Body.String())
				}
			}
			legacy := httptest.NewRecorder()
			ctx, _ := gin.CreateTestContext(legacy)
			ctx.Params = gin.Params{{Key: "id", Value: mj.MjId}}
			ctx.Request = httptest.NewRequest("GET", "/mj/image/"+mj.MjId, nil)
			relay.RelayMidjourneyImage(ctx)
			assert.Equal(t, 200, legacy.Code)
			assert.Equal(t, tc.want, legacy.Header().Get("Content-Type"))
			assert.Equal(t, "data", legacy.Body.String())
		})
	}
}

func TestLegacyMediaArtifactMIMEPrivacy(t *testing.T) {
	task := setupGenericTaskTest(t)
	secret := common.CryptoSecret
	common.CryptoSecret = "artifact-mime-test"
	t.Cleanup(func() { common.CryptoSecret = secret })
	task.Platform = constant.TaskPlatform("vertex-ai")
	task.PrivateData.Execution = &model.TaskExecutionSnapshot{TaskPlugin: &model.TaskPluginSnapshot{Key: "vertex-ai", Name: "Vertex AI", Version: "1.0.0", APIVersion: 1}}
	task.SetData(map[string]any{"name": "operation", "done": true, "response": map[string]any{"videos": []any{map[string]any{"mimeType": `video/mp4; name="private-provider.invalid.mp4"`}}}})
	require.NoError(t, model.DB.Save(task).Error)
	for _, dashboard := range []bool{false, true} {
		out := httptest.NewRecorder()
		c, _ := gin.CreateTestContext(out)
		c.Set("id", task.UserId)
		c.Set("role", common.RoleCommonUser)
		c.Params = gin.Params{{Key: "key", Value: task.TaskID}, {Key: "task_id", Value: task.TaskID}}
		c.Request = httptest.NewRequest("GET", "/artifacts", nil)
		if dashboard {
			GetDashboardTaskArtifacts(c)
		} else {
			GetTaskArtifacts(c)
		}
		require.Equal(t, 200, out.Code)
		assert.NotContains(t, out.Body.String(), "private-provider.invalid")
		var result struct {
			Artifacts []taskArtifactResponse `json:"artifacts"`
		}
		if dashboard {
			var wrapped struct {
				Data json.RawMessage `json:"data"`
			}
			require.NoError(t, common.Unmarshal(out.Body.Bytes(), &wrapped))
			require.NoError(t, common.Unmarshal(wrapped.Data, &result))
		} else {
			require.NoError(t, common.Unmarshal(out.Body.Bytes(), &result))
		}
		require.Len(t, result.Artifacts, 1)
		assert.Equal(t, "video/mp4", result.Artifacts[0].MimeType)
		assert.NotEmpty(t, result.Artifacts[0].ContentURL)
	}
}

func TestLegacyMediaMIMEOptionalAndMultipart(t *testing.T) {
	assert.Empty(t, service.PublicMediaType(""), "an omitted artifact MIME must remain omitted")
	task := setupGenericTaskTest(t)
	allowPrivateTaskMediaTest(t)
	const body = "--range-boundary\r\nContent-Type: video/mp4\r\nContent-Range: bytes 0-3/10\r\n\r\ndata\r\n--range-boundary--\r\n"
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", `multipart/byteranges; boundary=range-boundary; name="private-provider.invalid"`)
		w.WriteHeader(206)
		_, _ = w.Write([]byte(body))
	}))
	defer upstream.Close()
	out := httptest.NewRecorder()
	c, _ := gin.CreateTestContext(out)
	c.Request = httptest.NewRequest("GET", "/content", nil)
	c.Request.Header.Set("Range", "bytes=0-3,8-9")
	require.NoError(t, proxyTaskMedia(c, task, &relaychannel.TaskContentRequest{URL: upstream.URL, Method: "GET", Credentialless: true}))
	require.Equal(t, 206, out.Code)
	assert.Equal(t, body, out.Body.String())
	assert.NotContains(t, out.Header().Get("Content-Type"), "private-provider.invalid")
	mediaType, params, err := mime.ParseMediaType(out.Header().Get("Content-Type"))
	require.NoError(t, err)
	assert.Equal(t, "multipart/byteranges", mediaType)
	reader := multipart.NewReader(strings.NewReader(out.Body.String()), params["boundary"])
	part, err := reader.NextPart()
	require.NoError(t, err)
	data, err := io.ReadAll(part)
	require.NoError(t, err)
	assert.Equal(t, "data", string(data))
	assert.Equal(t, "bytes 0-3/10", part.Header.Get("Content-Range"))
}
