package controller

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/QuantumNous/new-api/common"
	"github.com/QuantumNous/new-api/model"
	"github.com/QuantumNous/new-api/relay"
	"github.com/gin-gonic/gin"
	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

func setupTaskPublicErrorRouter(t *testing.T) *gin.Engine {
	t.Helper()
	_ = setupModelListControllerTestDB(t)
	require.NoError(t, model.DB.AutoMigrate(&model.Task{}, &model.AuditLog{}))
	router := gin.New()
	router.Use(func(c *gin.Context) {
		c.Set("id", 7)
		c.Set("role", common.RoleAdminUser)
		c.Set("username", "admin")
		c.Next()
	})
	router.PUT("/api/task/:task_id/public-error", UpdateTaskPublicError)
	return router
}

// The administrator exposes or edits the message a task owner sees. The stored
// diagnostics, status and billing stay untouched, the public projections change
// only for this task, and every decision is audited.
func TestUpdateTaskPublicErrorControlsUserVisibleFailureMessage(t *testing.T) {
	router := setupTaskPublicErrorRouter(t)
	now := common.GetTimestamp()
	task := &model.Task{
		TaskID: "task_usermsg_1", Platform: "n17-video", UserId: 3, Group: "a",
		Action: "text_to_video", Status: model.TaskStatusFailure,
		FailReason: "第1个视频帧率不符合模型规范，请调整后重试。",
		SubmitTime: now - 10, FinishTime: now,
		Properties: model.Properties{OriginModelName: "video-model", Input: "{}"},
	}
	require.NoError(t, model.DB.Create(task).Error)

	call := func(taskID, mode, message, reason string) (int, map[string]any) {
		body, err := json.Marshal(map[string]string{"mode": mode, "message": message, "reason": reason})
		require.NoError(t, err)
		recorder := httptest.NewRecorder()
		request := httptest.NewRequest(http.MethodPut, "/api/task/"+taskID+"/public-error", strings.NewReader(string(body)))
		request.Header.Set("Content-Type", "application/json")
		router.ServeHTTP(recorder, request)
		envelope := struct {
			Success bool           `json:"success"`
			Data    map[string]any `json:"data"`
		}{}
		require.NoError(t, json.Unmarshal(recorder.Body.Bytes(), &envelope))
		return recorder.Code, envelope.Data
	}

	code, _ := call("task_usermsg_1", "deleted", "", "原因")
	require.Equal(t, http.StatusBadRequest, code, "invalid mode")
	code, _ = call("task_usermsg_1", "custom", "说明", "x")
	require.Equal(t, http.StatusBadRequest, code, "reason must be 2-200 characters")
	code, _ = call("task_usermsg_1", "custom", "结果见 https://example.com/video", "展示外链")
	require.Equal(t, http.StatusBadRequest, code, "addresses are rejected")
	code, _ = call("task_usermsg_1", "custom", "短", "说明")
	require.Equal(t, http.StatusBadRequest, code, "message must be 2-500 characters")

	code, payload := call("task_usermsg_1", "upstream", "", "用户素材帧率不合规")
	require.Equal(t, http.StatusOK, code, payload)
	require.Equal(t, map[string]any{"mode": "upstream", "message": "第1个视频帧率不符合模型规范，请调整后重试。"}, payload["public_error"])

	stored, err := model.GetTaskByTaskIdAny("task_usermsg_1")
	require.NoError(t, err)
	require.NotNil(t, stored.PrivateData.PublicError)
	assert.Equal(t, model.TaskPublicErrorUpstream, stored.PrivateData.PublicError.Mode)
	assert.Equal(t, "第1个视频帧率不符合模型规范，请调整后重试。", stored.PrivateData.PublicError.Message)
	assert.Equal(t, "用户素材帧率不合规", stored.PrivateData.PublicError.Reason)
	assert.Equal(t, "admin", stored.PrivateData.PublicError.Operator)
	assert.Greater(t, stored.PrivateData.PublicError.UpdatedAt, int64(0))
	assert.Equal(t, string(model.TaskStatusFailure), string(stored.Status))
	assert.Equal(t, "第1个视频帧率不符合模型规范，请调整后重试。", stored.FailReason)

	public := relay.PublicTaskModel2Dto(stored)
	assert.Equal(t, "第1个视频帧率不符合模型规范，请调整后重试。", public.FailReason)
	encoded, err := json.Marshal(public)
	require.NoError(t, err)
	assert.NotContains(t, string(encoded), "public_error")
	assert.NotContains(t, string(encoded), "admin_info")
	assert.Nil(t, public.Data)

	adminView := tasksToDto([]*model.Task{stored}, false, common.RoleAdminUser)
	require.NotNil(t, adminView[0].AdminInfo)
	assert.Equal(t, model.TaskPublicErrorUpstream, adminView[0].AdminInfo.PublicErrorMode)
	assert.Equal(t, "第1个视频帧率不符合模型规范，请调整后重试。", adminView[0].AdminInfo.PublicErrorMessage)

	code, payload = call("task_usermsg_1", "custom", "第1张参考图不符合当前模型规范，请更换后重试。", "给用户可执行的处理建议")
	require.Equal(t, http.StatusOK, code, payload)
	stored, err = model.GetTaskByTaskIdAny("task_usermsg_1")
	require.NoError(t, err)
	require.NotNil(t, stored.PrivateData.PublicError)
	assert.Equal(t, model.TaskPublicErrorCustom, stored.PrivateData.PublicError.Mode)
	assert.Equal(t, "第1张参考图不符合当前模型规范，请更换后重试。", relay.PublicTaskModel2Dto(stored).FailReason)

	code, payload = call("task_usermsg_1", "custom", "第1张参考图不符合当前模型规范，请更换后重试。", "重复提交")
	require.Equal(t, http.StatusOK, code, "repeating the same value is idempotent")

	code, payload = call("task_usermsg_1", "default", "", "恢复默认文案")
	require.Equal(t, http.StatusOK, code, payload)
	require.Equal(t, map[string]any{"mode": "default"}, payload["public_error"])
	stored, err = model.GetTaskByTaskIdAny("task_usermsg_1")
	require.NoError(t, err)
	assert.Nil(t, stored.PrivateData.PublicError)
	assert.Equal(t, "Task failed", relay.PublicTaskModel2Dto(stored).FailReason)

	succeeded := &model.Task{TaskID: "task_usermsg_ok", Platform: "n17-video", UserId: 3, Group: "a", Action: "text_to_video", Status: model.TaskStatusSuccess, SubmitTime: now - 10, FinishTime: now}
	require.NoError(t, model.DB.Create(succeeded).Error)
	code, _ = call("task_usermsg_ok", "custom", "说明内容", "不适用")
	require.Equal(t, http.StatusBadRequest, code, "only failed tasks can be edited")
	code, _ = call("task_usermsg_missing", "custom", "说明内容", "任务不存在")
	require.Equal(t, http.StatusNotFound, code)
}
