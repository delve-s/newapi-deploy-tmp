package model

import "strings"

// TaskPublicFailMessage returns the administrator-approved message shown to
// the task owner, or empty when the default neutral projection must apply.
func TaskPublicFailMessage(task *Task) string {
	if task == nil || task.Status != TaskStatusFailure {
		return ""
	}
	override := task.PrivateData.PublicError
	if override == nil {
		return ""
	}
	if override.Mode != TaskPublicErrorUpstream && override.Mode != TaskPublicErrorCustom {
		return ""
	}
	return strings.TrimSpace(override.Message)
}
