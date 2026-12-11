package controller

import (
	"errors"
	"net/http"
	"strings"
	"unicode/utf8"

	"github.com/QuantumNous/new-api/common"
	"github.com/QuantumNous/new-api/model"
	"github.com/QuantumNous/new-api/service"
	"github.com/gin-gonic/gin"
	"gorm.io/gorm"
)

type taskPublicErrorRequest struct {
	Mode    string `json:"mode"`
	Message string `json:"message"`
	Reason  string `json:"reason"`
}

// UpdateTaskPublicError lets an administrator choose the failure message a
// task owner sees: the neutral default, the stored reason after validation, or
// a custom note. Diagnostics, task status and billing never change; every
// decision is recorded in the audit log.
func UpdateTaskPublicError(c *gin.Context) {
	var req taskPublicErrorRequest
	if err := c.ShouldBindJSON(&req); err != nil {
		common.ApiErrorStatus(c, http.StatusBadRequest, common.NewMessage("invalid request"))
		return
	}
	req.Mode = strings.ToLower(strings.TrimSpace(req.Mode))
	req.Message = strings.TrimSpace(req.Message)
	req.Reason = strings.TrimSpace(req.Reason)
	if req.Mode != model.TaskPublicErrorDefault && req.Mode != model.TaskPublicErrorUpstream && req.Mode != model.TaskPublicErrorCustom {
		common.ApiErrorStatus(c, http.StatusBadRequest, common.NewMessage("invalid public error mode"))
		return
	}
	if reasonLength := utf8.RuneCountInString(req.Reason); reasonLength < 2 || reasonLength > 200 {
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
		common.ApiErrorStatus(c, http.StatusBadRequest, common.NewMessage("only failed tasks can be edited"))
		return
	}
	message := req.Message
	if req.Mode == model.TaskPublicErrorUpstream {
		message = strings.TrimSpace(task.FailReason)
		if message == "" {
			common.ApiErrorStatus(c, http.StatusBadRequest, common.NewMessage("the task has no stored failure reason"))
			return
		}
	}
	if req.Mode != model.TaskPublicErrorDefault {
		if messageLength := utf8.RuneCountInString(message); messageLength < 2 || messageLength > 500 {
			common.ApiErrorStatus(c, http.StatusBadRequest, common.NewMessage("a message between 2 and 500 characters is required"))
			return
		}
		if err := service.ValidateTaskPublicErrorText(message); err != nil {
			common.ApiErrorStatus(c, http.StatusBadRequest, common.NewMessage("message contains address or credential-like content"))
			return
		}
	}
	current := task.PrivateData.PublicError
	if req.Mode == model.TaskPublicErrorDefault {
		if current == nil {
			common.ApiSuccess(c, publicErrorResponse(task.TaskID, model.TaskPublicErrorDefault, ""))
			return
		}
	} else if current != nil && current.Mode == req.Mode && current.Message == message {
		common.ApiSuccess(c, publicErrorResponse(task.TaskID, req.Mode, message))
		return
	}
	if req.Mode == model.TaskPublicErrorDefault {
		task.PrivateData.PublicError = nil
	} else {
		task.PrivateData.PublicError = &model.TaskPublicError{
			Mode:      req.Mode,
			Message:   message,
			Reason:    req.Reason,
			Operator:  c.GetString("username"),
			UpdatedAt: common.GetTimestamp(),
		}
	}
	if err := model.UpdateTaskPrivateData(task); err != nil {
		common.ApiErrorStatus(c, http.StatusInternalServerError, common.NewMessage("failed to save the task record"))
		return
	}
	content := "Task " + task.TaskID + " public error reset to default"
	if req.Mode != model.TaskPublicErrorDefault {
		content = "Task " + task.TaskID + " public error set to " + req.Mode
	}
	model.RecordAuditLog(c, model.AuditLog{
		UserId: c.GetInt("id"), Username: c.GetString("username"), ActorRole: c.GetInt("role"),
		Category: model.AuditCategoryOperation, Action: "task.public_error", Success: true,
		Content: content,
		Other: model.AuditOther{Op: &model.AuditOperation{Action: "task.public_error", Params: model.AuditFields{
			"task_id": task.TaskID, "mode": req.Mode, "reason": req.Reason,
		}}},
	})
	common.ApiSuccess(c, publicErrorResponse(task.TaskID, req.Mode, message))
}

func publicErrorResponse(taskID, mode, message string) gin.H {
	value := gin.H{"mode": mode}
	if message != "" {
		value["message"] = message
	}
	return gin.H{"task_id": taskID, "public_error": value}
}
