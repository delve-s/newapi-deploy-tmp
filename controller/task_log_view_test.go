package controller

import (
	"net/http"
	"net/http/httptest"
	"strconv"
	"testing"

	"github.com/QuantumNous/new-api/common"
	"github.com/QuantumNous/new-api/constant"
	"github.com/QuantumNous/new-api/dto"
	"github.com/QuantumNous/new-api/model"
	"github.com/QuantumNous/new-api/relay"
	relayconstant "github.com/QuantumNous/new-api/relay/constant"
	"github.com/QuantumNous/new-api/setting/system_setting"
	"github.com/gin-gonic/gin"
	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

func TestTaskLogDTOSeparatesUserAdminAndRootDetails(t *testing.T) {
	task := &model.Task{
		TaskID:   "task_public",
		Platform: "document-parser",
		PrivateData: model.TaskPrivateData{
			Key:            "channel-secret-canary",
			UpstreamTaskID: "upstream-private",
			NodeName:       "node-a",
			Execution: &model.TaskExecutionSnapshot{
				RequestID:   "request-public",
				RequestPath: "/v1/documents",
				TaskPlugin: &model.TaskPluginSnapshot{
					Key:     "document-parser",
					Name:    "Document Parser",
					Version: "1.2.3",
					Author: &model.TaskPluginAuthorSnapshot{
						Name: "Community Author",
						URL:  "https://plugins.example/author",
					},
					APIVersion: 1,
					Generation: 42,
				},
			},
		},
	}

	userView := tasksToDto([]*model.Task{task}, false, common.RoleCommonUser)[0]
	assert.Nil(t, userView.AdminInfo)
	assert.Nil(t, userView.RootInfo)

	adminView := tasksToDto([]*model.Task{task}, false, common.RoleAdminUser)[0]
	require.NotNil(t, adminView.AdminInfo)
	require.NotNil(t, adminView.AdminInfo.TaskPlugin)
	assert.Equal(t, "document-parser", adminView.AdminInfo.TaskPlugin.Key)
	assert.Equal(t, "Document Parser", adminView.AdminInfo.TaskPlugin.Name)
	assert.Equal(t, "1.2.3", adminView.AdminInfo.TaskPlugin.Version)
	require.NotNil(t, adminView.AdminInfo.TaskPlugin.Author)
	assert.Equal(t, "Community Author", adminView.AdminInfo.TaskPlugin.Author.Name)
	assert.Equal(t, "https://plugins.example/author", adminView.AdminInfo.TaskPlugin.Author.URL)
	assert.Equal(t, "request-public", adminView.AdminInfo.RequestID)
	assert.Equal(t, "/v1/documents", adminView.AdminInfo.RequestPath)
	assert.Nil(t, adminView.RootInfo)

	rootView := tasksToDto([]*model.Task{task}, false, common.RoleRootUser)[0]
	require.NotNil(t, rootView.AdminInfo)
	require.NotNil(t, rootView.RootInfo)
	require.NotNil(t, rootView.RootInfo.TaskPlugin)
	assert.Equal(t, 1, rootView.RootInfo.TaskPlugin.APIVersion)
	assert.Equal(t, uint64(42), rootView.RootInfo.TaskPlugin.Generation)
	assert.Equal(t, "upstream-private", rootView.RootInfo.UpstreamTaskID)
	assert.Equal(t, "node-a", rootView.RootInfo.NodeName)

	adminJSON, err := common.Marshal(adminView)
	require.NoError(t, err)
	assert.NotContains(t, string(adminJSON), "channel-secret-canary")
	assert.NotContains(t, string(adminJSON), "upstream-private")

	rootJSON, err := common.Marshal(rootView)
	require.NoError(t, err)
	assert.NotContains(t, string(rootJSON), "channel-secret-canary")
	assert.Contains(t, string(rootJSON), "upstream-private")
}

func TestTaskLogDTODoesNotInventHistoricalPluginProvenance(t *testing.T) {
	task := &model.Task{
		TaskID:   "task_without_snapshot",
		Platform: "document-parser",
	}

	adminView := tasksToDto([]*model.Task{task}, false, common.RoleAdminUser)[0]

	assert.Nil(t, adminView.AdminInfo)
	assert.Nil(t, adminView.RootInfo)
}

func TestTaskLogDTOReplacesLegacyVideoURLWithAvailabilityFlag(t *testing.T) {
	task := &model.Task{
		TaskID:     "task_legacy_video",
		Platform:   "jimeng",
		Action:     constant.TaskActionTextToVideo,
		Status:     model.TaskStatusSuccess,
		FailReason: "https://private-upstream.invalid/video.mp4?signature=secret",
	}

	view := tasksToDto([]*model.Task{task}, false, common.RoleCommonUser)[0]
	assert.True(t, view.LegacyVideoAvailable)
	assert.Empty(t, view.ResultURL)
	assert.Empty(t, view.FailReason)
	encoded, err := common.Marshal(view)
	require.NoError(t, err)
	assert.NotContains(t, string(encoded), "private-upstream.invalid")
	assert.NotContains(t, string(encoded), "result_url")
	assert.Contains(t, string(encoded), "legacy_video_available")
}

func TestTaskLogDTOHidesVideoFailureReasonAndDoesNotMarkPluginTaskLegacy(t *testing.T) {
	failed := &model.Task{
		TaskID:     "task_failed",
		Platform:   "jimeng",
		Action:     constant.TaskActionTextToVideo,
		Status:     model.TaskStatusFailure,
		FailReason: "provider rejected the request",
	}
	failedView := tasksToDto([]*model.Task{failed}, false, common.RoleCommonUser)[0]
	assert.Equal(t, "Task failed", failedView.FailReason)
	assert.False(t, failedView.LegacyVideoAvailable)

	pluginTask := &model.Task{
		TaskID:     "task_plugin_video",
		Platform:   "community-video",
		Action:     constant.TaskActionTextToVideo,
		Status:     model.TaskStatusSuccess,
		FailReason: "https://stale-upstream.invalid/plugin-video.mp4",
		PrivateData: model.TaskPrivateData{
			ResultURL: "https://private-upstream.invalid/plugin-video.mp4",
			Execution: &model.TaskExecutionSnapshot{
				TaskPlugin: &model.TaskPluginSnapshot{Key: "community-video"},
			},
		},
	}
	pluginView := tasksToDto([]*model.Task{pluginTask}, false, common.RoleCommonUser)[0]
	assert.False(t, pluginView.LegacyVideoAvailable)
	assert.Empty(t, pluginView.ResultURL)
	assert.Empty(t, pluginView.FailReason)
}

func TestPublicVideoTaskViewsHideSupplierDetails(t *testing.T) {
	previousAddress := system_setting.ServerAddress
	system_setting.ServerAddress = "https://gateway.example"
	t.Cleanup(func() { system_setting.ServerAddress = previousAddress })

	for _, status := range []model.TaskStatus{model.TaskStatusSuccess, model.TaskStatusFailure, model.TaskStatusInProgress} {
		t.Run(string(status), func(t *testing.T) {
			task := setupGenericTaskTest(t)
			task.Platform = "n10-sd"
			task.Action = constant.TaskActionTextToVideo
			task.Status = status
			task.FailReason = "supplier-canary rejected https://supplier-canary.invalid/private"
			task.Properties = model.Properties{Input: "user prompt", OriginModelName: "video-N10", UpstreamModelName: "supplier-canary-model"}
			task.Data = []byte(`{"url":"https://supplier-canary.invalid/video","metadata":{"vendor":"supplier-canary"},"seconds":"5"}`)
			task.PrivateData.ResultURL = "https://supplier-canary.invalid/video"
			require.NoError(t, model.DB.Save(task).Error)

			for _, path := range []string{"/v1/video/generations/" + task.TaskID, "/v1/tasks/" + task.TaskID, "/api/task/self"} {
				t.Run(path, func(t *testing.T) {
					recorder := httptest.NewRecorder()
					c, _ := gin.CreateTestContext(recorder)
					c.Set("id", task.UserId)
					c.Set("role", common.RoleCommonUser)
					c.Request = httptest.NewRequest(http.MethodGet, path, nil)
					switch path {
					case "/api/task/self":
						GetUserTask(c)
					case "/v1/tasks/" + task.TaskID:
						c.Params = gin.Params{{Key: "key", Value: task.TaskID}}
						GetTask(c)
					default:
						c.Params = gin.Params{{Key: "task_id", Value: task.TaskID}}
						require.Nil(t, relay.RelayTaskFetch(c, relayconstant.RelayModeVideoFetchByID))
					}
					assert.Equal(t, http.StatusOK, recorder.Code)
					assert.NotContains(t, recorder.Body.String(), "supplier-canary")
					assert.Contains(t, recorder.Body.String(), task.TaskID)
					if status == model.TaskStatusFailure {
						assert.Contains(t, recorder.Body.String(), "Task failed")
					}
					if path == "/v1/video/generations/"+task.TaskID {
						var response dto.TaskResponse[dto.TaskDto]
						require.NoError(t, common.Unmarshal(recorder.Body.Bytes(), &response))
						assert.Equal(t, "success", response.Code)
						assert.Equal(t, string(status), response.Data.Status)
						assert.Equal(t, "null", string(response.Data.Data))
						if status == model.TaskStatusSuccess {
							assert.Equal(t, "https://gateway.example/v1/videos/"+task.TaskID+"/content", response.Data.ResultURL)
							assert.Contains(t, recorder.Body.String(), "video-N10")
							assert.Contains(t, recorder.Body.String(), "user prompt")
						} else {
							assert.Empty(t, response.Data.ResultURL)
						}
					}
				})
			}

			for _, role := range []int{common.RoleAdminUser, common.RoleRootUser} {
				admin := tasksToDto([]*model.Task{task}, false, role)[0]
				assert.Equal(t, task.FailReason, admin.FailReason)
				assert.Equal(t, task.Properties, admin.Properties)
				assert.Equal(t, task.Data, admin.Data)
			}
			stored, exists, err := model.GetByTaskId(task.UserId, task.TaskID)
			require.NoError(t, err)
			require.True(t, exists)
			assert.Equal(t, task.Data, stored.Data)
			assert.Equal(t, task.Properties, stored.Properties)
			assert.Equal(t, task.FailReason, stored.FailReason)
			assert.Equal(t, task.PrivateData.ResultURL, stored.PrivateData.ResultURL)
		})
	}
}

func TestPublicVideoTaskClassificationAndOtherTaskCompatibility(t *testing.T) {
	for _, action := range []string{"generate", "textGenerate", "firstTailGenerate", "referenceGenerate", "remixGenerate", constant.TaskActionTextToVideo} {
		t.Run(action, func(t *testing.T) {
			task := &model.Task{Action: action, Status: model.TaskStatusFailure, FailReason: "supplier-canary"}
			require.True(t, relay.IsVideoTask(task))
			assert.Equal(t, "Task failed", tasksToDto([]*model.Task{task}, false, common.RoleCommonUser)[0].FailReason)
		})
	}
	for _, path := range []string{"/v1/videos", "/v1/video/generations", "/v1/videos/task_public/remix"} {
		task := &model.Task{Action: "custom-video", PrivateData: model.TaskPrivateData{Execution: &model.TaskExecutionSnapshot{RequestPath: path}}}
		assert.True(t, relay.IsVideoTask(task), path)
	}
	assert.False(t, relay.IsVideoTask(nil))
	for _, platform := range []constant.TaskPlatform{"document-parser", constant.TaskPlatformSuno, constant.TaskPlatformMidjourney} {
		t.Run(string(platform), func(t *testing.T) {
			task := &model.Task{Platform: platform, Action: "parse", Status: model.TaskStatusFailure, FailReason: "invalid document", Data: []byte(`{"text":"document result"}`), Properties: model.Properties{OriginModelName: "document", UpstreamModelName: "parser"}}
			if platform != "document-parser" {
				task.Action = "generate"
			}
			assert.False(t, relay.IsVideoTask(task))
			assert.Equal(t, relay.TaskModel2Dto(task), tasksToDto([]*model.Task{task}, false, common.RoleCommonUser)[0])
		})
	}
	discarded := &model.Task{TaskID: "task_discarded", Status: model.TaskStatusSuccess, PrivateData: model.TaskPrivateData{ResultDiscarded: true}}
	assert.Empty(t, relay.PublicVideoTaskModel2Dto(discarded).ResultURL)
}

func TestGenericVideoTaskQueryKeepsOwnershipAndDiscardedResultChecks(t *testing.T) {
	task := setupGenericTaskTest(t)
	task.Data = []byte(`{"secret":"supplier-canary"}`)
	require.NoError(t, model.DB.Save(task).Error)
	for _, discarded := range []bool{false, true} {
		task.PrivateData.ResultDiscarded = discarded
		require.NoError(t, model.DB.Save(task).Error)
		for _, userID := range []int{task.UserId, task.UserId + 1} {
			if !discarded && userID == task.UserId {
				continue
			}
			recorder := httptest.NewRecorder()
			c, _ := gin.CreateTestContext(recorder)
			c.Set("id", userID)
			c.Params = gin.Params{{Key: "task_id", Value: task.TaskID}}
			c.Request = httptest.NewRequest(http.MethodGet, "/v1/video/generations/"+task.TaskID, nil)
			err := relay.RelayTaskFetch(c, relayconstant.RelayModeVideoFetchByID)
			require.NotNil(t, err)
			assert.Equal(t, "task_not_exist", err.Code)
			assert.Empty(t, recorder.Body.String())
		}
	}
}

func TestGenericVideoRealtimeQueryUsesGatewayContentURL(t *testing.T) {
	previousAddress := system_setting.ServerAddress
	system_setting.ServerAddress = "https://gateway.example"
	t.Cleanup(func() { system_setting.ServerAddress = previousAddress })
	for _, status := range []model.TaskStatus{model.TaskStatusSuccess, model.TaskStatusFailure} {
		t.Run(string(status), func(t *testing.T) {
			task := setupGenericTaskTest(t)
			task.Status = status
			allowPrivateTaskMediaTest(t)
			upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				w.Header().Set("Content-Type", "application/json")
				if status == model.TaskStatusFailure {
					_, _ = w.Write([]byte(`{"name":"operations/video-1","done":true,"error":{"code":3,"message":"supplier-canary rejected"}}`))
					return
				}
				_, _ = w.Write([]byte(`{"name":"operations/video-1","done":true,"response":{"generateVideoResponse":{"generatedSamples":[{"video":{"uri":"https://supplier-canary.invalid/video.mp4"}}]}}}`))
			}))
			t.Cleanup(upstream.Close)
			require.NoError(t, model.DB.Model(&model.Channel{}).Where("id = ?", task.ChannelId).Updates(map[string]any{
				"type": constant.ChannelTypeGemini, "base_url": upstream.URL,
			}).Error)
			task.Platform = constant.TaskPlatform(strconv.Itoa(constant.ChannelTypeGemini))
			task.Action = constant.TaskActionTextToVideo
			task.PrivateData.UpstreamTaskID = "b3BlcmF0aW9ucy92aWRlby0x"
			task.PrivateData.ResultURL = "https://supplier-canary.invalid/video.mp4"
			require.NoError(t, model.DB.Save(task).Error)
			recorder := httptest.NewRecorder()
			c, _ := gin.CreateTestContext(recorder)
			c.Set("id", task.UserId)
			c.Params = gin.Params{{Key: "task_id", Value: task.TaskID}}
			c.Request = httptest.NewRequest(http.MethodGet, "/v1/video/generations/"+task.TaskID, nil)
			require.Nil(t, relay.RelayTaskFetch(c, relayconstant.RelayModeVideoFetchByID))
			assert.Equal(t, http.StatusOK, recorder.Code)
			assert.NotContains(t, recorder.Body.String(), "supplier-canary")
			var response dto.TaskResponse[map[string]any]
			require.NoError(t, common.Unmarshal(recorder.Body.Bytes(), &response))
			if status == model.TaskStatusSuccess {
				assert.Equal(t, "succeeded", response.Data["status"])
				assert.Equal(t, "https://gateway.example/v1/videos/"+task.TaskID+"/content", response.Data["url"])
			} else {
				assert.Equal(t, "failed", response.Data["status"])
				assert.Empty(t, response.Data["url"])
			}
		})
	}
}
