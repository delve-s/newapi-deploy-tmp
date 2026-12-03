package controller

import (
	"errors"
	"net/http"
	"strings"
	"unicode/utf8"

	"github.com/QuantumNous/new-api/common"
	"github.com/QuantumNous/new-api/model"
	perfmetrics "github.com/QuantumNous/new-api/pkg/perf_metrics"
	"github.com/gin-gonic/gin"
	"gorm.io/gorm"
)

type taskMetricStatusRequest struct {
	Status string `json:"status"`
	Reason string `json:"reason"`
}

// UpdateTaskMetricStatus lets an administrator decide whether a failed task
// counts toward the model-square success rate. It only adjusts the aggregated
// health sample and records the decision; the task outcome, fail reason and
// billing that the user sees are never changed.
func UpdateTaskMetricStatus(c *gin.Context) {
	var req taskMetricStatusRequest
	if err := c.ShouldBindJSON(&req); err != nil {
		common.ApiErrorStatus(c, http.StatusBadRequest, common.NewMessage("invalid request"))
		return
	}
	req.Status = strings.ToLower(strings.TrimSpace(req.Status))
	req.Reason = strings.TrimSpace(req.Reason)
	if req.Status != model.TaskMetricStatusExcluded && req.Status != model.TaskMetricStatusCounted {
		common.ApiErrorStatus(c, http.StatusBadRequest, common.NewMessage("invalid metric status"))
		return
	}
	reasonLength := utf8.RuneCountInString(req.Reason)
	if req.Status == model.TaskMetricStatusExcluded && (reasonLength < 2 || reasonLength > 200) {
		common.ApiErrorStatus(c, http.StatusBadRequest, common.NewMessage("a reason between 2 and 200 characters is required"))
		return
	}
	task, err := model.GetTaskByTaskIdAny(c.Param("task_id"))
	if err != nil {
		if errors.Is(err, gorm.ErrRecordNotFound) || task == nil {
			common.ApiErrorStatus(c, http.StatusNotFound, common.NewMessage("task not found"))
			return
		}
		common.ApiErrorStatus(c, http.StatusInternalServerError, common.NewMessage("failed to load task"))
		return
	}
	if task.Status != model.TaskStatusFailure {
		common.ApiErrorStatus(c, http.StatusBadRequest, common.NewMessage("only failed tasks can be reclassified"))
		return
	}
	previous := model.TaskMetricStatusCounted
	if metric := task.PrivateData.Metric; metric != nil && metric.Status != "" {
		previous = metric.Status
	}
	if previous == req.Status {
		common.ApiSuccess(c, gin.H{"task_id": task.TaskID, "metric_status": req.Status})
		return
	}
	delta := int64(-1)
	if req.Status == model.TaskMetricStatusCounted {
		delta = 1
	}
	if err := perfmetrics.AdjustTaskSample(task, delta); err != nil {
		common.ApiErrorStatus(c, http.StatusInternalServerError, common.NewMessage("failed to adjust the success-rate sample"))
		return
	}
	task.PrivateData.Metric = &model.TaskMetricStatus{
		Status:    req.Status,
		Reason:    req.Reason,
		Operator:  c.GetString("username"),
		UpdatedAt: common.GetTimestamp(),
	}
	if err := model.UpdateTaskPrivateData(task); err != nil {
		// Restore the sample so the aggregate and the task record stay consistent.
		_ = perfmetrics.AdjustTaskSample(task, -delta)
		common.ApiErrorStatus(c, http.StatusInternalServerError, common.NewMessage("failed to save the task record"))
		return
	}
	content := "Task " + task.TaskID + " excluded from success-rate metrics"
	if req.Status == model.TaskMetricStatusCounted {
		content = "Task " + task.TaskID + " restored to success-rate metrics"
	}
	model.RecordAuditLog(c, model.AuditLog{
		UserId: c.GetInt("id"), Username: c.GetString("username"), ActorRole: c.GetInt("role"),
		Category: model.AuditCategoryOperation, Action: "task.metric_status", Success: true,
		Content: content,
		Other: model.AuditOther{Op: &model.AuditOperation{Action: "task.metric_status", Params: model.AuditFields{
			"task_id": task.TaskID, "status": req.Status, "reason": req.Reason,
		}}},
	})
	common.ApiSuccess(c, gin.H{"task_id": task.TaskID, "metric_status": req.Status})
}
