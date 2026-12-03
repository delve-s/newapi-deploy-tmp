package controller

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/QuantumNous/new-api/common"
	"github.com/QuantumNous/new-api/model"
	perfmetrics "github.com/QuantumNous/new-api/pkg/perf_metrics"
	"github.com/QuantumNous/new-api/relay"
	relaycommon "github.com/QuantumNous/new-api/relay/common"
	"github.com/gin-gonic/gin"
	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

func setupTaskMetricStatusRouter(t *testing.T) *gin.Engine {
	t.Helper()
	db := setupModelListControllerTestDB(t)
	require.NoError(t, db.AutoMigrate(&model.Task{}, &model.PerfMetric{}, &model.AuditLog{}))
	router := gin.New()
	router.Use(func(c *gin.Context) {
		c.Set("id", 7)
		c.Set("role", common.RoleAdminUser)
		c.Set("username", "admin")
		c.Next()
	})
	router.PUT("/api/task/:task_id/metric-status", UpdateTaskMetricStatus)
	return router
}

// The administrator marks a failed task as user-caused: the success-rate sample
// drops it, the audit-annotated task record keeps the decision, and the public
// task view is byte-for-byte unaffected in status, fail reason and data.
func TestUpdateTaskMetricStatusExcludesFailureFromSuccessRate(t *testing.T) {
	router := setupTaskMetricStatusRouter(t)
	modelName := "video-" + strings.ReplaceAll(t.Name(), "/", "-")
	now := common.GetTimestamp()
	properties := model.Properties{OriginModelName: modelName, Input: "{}"}
	task := &model.Task{TaskID: "task_metric_1", Platform: "n17-video", UserId: 3, Group: "a", Action: "text_to_video", Status: model.TaskStatusFailure, FailReason: "第1个视频帧率不符合模型规范，请调整后重试。", SubmitTime: now - 10, FinishTime: now, Properties: properties}
	require.NoError(t, model.DB.Create(task).Error)
	perfmetrics.RecordTaskResult(task, relaycommon.FailTaskInfo("frame rate"))
	perfmetrics.RecordTaskResult(&model.Task{Status: model.TaskStatusSuccess, Group: "a", FinishTime: now, Properties: properties}, nil)
	rate := func() float64 {
		result, err := perfmetrics.Query(perfmetrics.QueryParams{Model: modelName, Hours: 24})
		require.NoError(t, err)
		return result.Summary.SuccessRate
	}
	require.InDelta(t, 50.0, rate(), 0.01)

	call := func(taskID, status, reason string) (int, map[string]any) {
		body, err := json.Marshal(map[string]string{"status": status, "reason": reason})
		require.NoError(t, err)
		recorder := httptest.NewRecorder()
		request := httptest.NewRequest(http.MethodPut, "/api/task/"+taskID+"/metric-status", strings.NewReader(string(body)))
		request.Header.Set("Content-Type", "application/json")
		router.ServeHTTP(recorder, request)
		envelope := struct {
			Success bool           `json:"success"`
			Data    map[string]any `json:"data"`
		}{}
		require.NoError(t, json.Unmarshal(recorder.Body.Bytes(), &envelope))
		return recorder.Code, envelope.Data
	}

	code, _ := call("task_metric_1", "excluded", "")
	require.Equal(t, http.StatusBadRequest, code, "a reason is required")
	code, _ = call("task_metric_1", "deleted", "x")
	require.Equal(t, http.StatusBadRequest, code)
	code, payload := call("task_metric_1", "excluded", "用户素材帧率不合规")
	require.Equal(t, http.StatusOK, code, payload)
	assert.Equal(t, "excluded", payload["metric_status"])
	require.InDelta(t, 100.0, rate(), 0.01)

	stored, err := model.GetTaskByTaskIdAny("task_metric_1")
	require.NoError(t, err)
	require.NotNil(t, stored.PrivateData.Metric)
	assert.Equal(t, model.TaskMetricStatusExcluded, stored.PrivateData.Metric.Status)
	assert.Equal(t, "用户素材帧率不合规", stored.PrivateData.Metric.Reason)
	assert.Equal(t, "admin", stored.PrivateData.Metric.Operator)
	assert.Greater(t, stored.PrivateData.Metric.UpdatedAt, int64(0))
	assert.Equal(t, "FAILURE", string(stored.Status))
	assert.Equal(t, "第1个视频帧率不符合模型规范，请调整后重试。", stored.FailReason)

	adminView := tasksToDto([]*model.Task{stored}, false, common.RoleAdminUser)
	require.NotNil(t, adminView[0].AdminInfo)
	assert.Equal(t, "excluded", adminView[0].AdminInfo.MetricStatus)
	public := relay.PublicTaskModel2Dto(stored)
	encoded, err := json.Marshal(public)
	require.NoError(t, err)
	assert.NotContains(t, string(encoded), "metric_status")
	assert.NotContains(t, string(encoded), "admin_info")
	assert.Nil(t, public.Data)
	assert.Equal(t, "Task failed", public.FailReason)

	code, _ = call("task_metric_1", "excluded", "again")
	require.Equal(t, http.StatusOK, code, "repeating the same status is idempotent")
	require.InDelta(t, 100.0, rate(), 0.01)

	code, payload = call("task_metric_1", "counted", "")
	require.Equal(t, http.StatusOK, code, payload)
	assert.Equal(t, "counted", payload["metric_status"])
	require.InDelta(t, 50.0, rate(), 0.01)
	stored, err = model.GetTaskByTaskIdAny("task_metric_1")
	require.NoError(t, err)
	assert.Equal(t, model.TaskMetricStatusCounted, stored.PrivateData.Metric.Status)

	succeeded := &model.Task{TaskID: "task_metric_ok", Platform: "n17-video", UserId: 3, Group: "a", Action: "text_to_video", Status: model.TaskStatusSuccess, SubmitTime: now - 10, FinishTime: now, Properties: properties}
	require.NoError(t, model.DB.Create(succeeded).Error)
	code, _ = call("task_metric_ok", "excluded", "not applicable")
	require.Equal(t, http.StatusBadRequest, code, "only failed tasks can be reclassified")
	code, _ = call("task_metric_missing", "excluded", "unknown")
	require.Equal(t, http.StatusNotFound, code)
}
