package controller

import (
	"errors"
	"net/http"
	"os"

	"github.com/QuantumNous/new-api/common"
	"github.com/QuantumNous/new-api/model"
	"github.com/QuantumNous/new-api/service"
	"github.com/gin-gonic/gin"
)

// GetVideoRequestRecord is deliberately separate from task/log DTOs and their
// export endpoints. Both routing middleware and this handler require root.
func GetVideoRequestRecord(c *gin.Context) {
	c.Header("Cache-Control", "private, no-store")
	c.Header("Pragma", "no-cache")
	if c.GetInt("role") != common.RoleRootUser {
		c.AbortWithStatus(http.StatusForbidden)
		return
	}
	requestID := c.Query("request_id")
	if taskID := c.Query("task_id"); taskID != "" {
		task, exists, err := model.GetUniqueByOnlyTaskId(taskID)
		if err != nil {
			common.ApiErrorT(c, "Failed to query task")
			return
		}
		if !exists || task.PrivateData.Execution == nil {
			common.ApiSuccess(c, gin.H{"available": false})
			return
		}
		requestID = task.PrivateData.Execution.RequestID
	}
	if requestID == "" || len(requestID) > 128 {
		c.AbortWithStatus(http.StatusBadRequest)
		return
	}
	record, err := service.ReadVideoRequestRecord(requestID)
	if errors.Is(err, os.ErrNotExist) {
		common.ApiSuccess(c, gin.H{"available": false})
		return
	}
	if err != nil {
		common.ApiErrorT(c, "Failed to read video request record")
		return
	}
	common.ApiSuccess(c, gin.H{"available": true, "record": record})
}
