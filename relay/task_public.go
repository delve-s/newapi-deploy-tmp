package relay

import (
	"net/url"
	"strings"

	"github.com/QuantumNous/new-api/constant"
	"github.com/QuantumNous/new-api/dto"
	"github.com/QuantumNous/new-api/model"
	"github.com/QuantumNous/new-api/relay/channel/task/taskcommon"
)

// IsVideoTask identifies video summaries without interpreting vendor payloads
// or treating unrelated document, image and audio tasks as videos.
func IsVideoTask(task *model.Task) bool {
	if task == nil || task.Platform == constant.TaskPlatformSuno || task.Platform == constant.TaskPlatformMidjourney {
		return false
	}
	switch constant.NormalizeTaskAction(task.Action) {
	case constant.TaskActionImageToVideo, constant.TaskActionTextToVideo,
		constant.TaskActionFirstTailToVideo, constant.TaskActionReferenceToVideo,
		constant.TaskActionRemix:
		return true
	}
	if execution := task.PrivateData.Execution; execution != nil {
		return execution.RequestPath == "/v1/videos" ||
			execution.RequestPath == "/v1/video/generations" ||
			strings.HasPrefix(execution.RequestPath, "/v1/videos/")
	}
	return false
}

// PublicTaskModel2Dto deliberately excludes the upstream snapshot. The
// original task remains available to polling, settlement, content retrieval
// and the administrator's diagnostic projection.
func PublicTaskModel2Dto(task *model.Task) *dto.TaskDto {
	view := TaskModel2Dto(task)
	view.Data = nil
	view.ChannelId = 0
	view.FailReason = ""
	view.ResultURL = ""
	view.Properties = model.Properties{
		Input:           task.Properties.Input,
		OriginModelName: task.Properties.OriginModelName,
	}
	if task.Status == model.TaskStatusFailure {
		view.FailReason = "Task failed"
		if message := model.TaskPublicFailMessage(task); message != "" {
			view.FailReason = message
		}
	}
	if IsVideoTask(task) && task.Status == model.TaskStatusSuccess && task.ResultRetrievable() {
		view.ResultURL = taskcommon.BuildProxyURL(url.PathEscape(task.TaskID))
	}
	return view
}

func PublicVideoTaskModel2Dto(task *model.Task) *dto.TaskDto {
	return PublicTaskModel2Dto(task)
}
