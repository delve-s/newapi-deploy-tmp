package service

import (
	"encoding/json"
	"strconv"
	"strings"

	"github.com/QuantumNous/new-api/common"
	"github.com/QuantumNous/new-api/dto"
	"github.com/QuantumNous/new-api/model"
	"github.com/gin-gonic/gin"
)

// PublicMidjourneyTask serves both dashboard and relay queries. Build a new
// view so URLs and diagnostic metadata in the persisted task stay untouched.
func PublicMidjourneyTask(task *model.Midjourney) *model.Midjourney {
	view := &model.Midjourney{
		Id: task.Id, Code: task.Code, UserId: task.UserId, Action: task.Action, MjId: task.MjId,
		Prompt: task.Prompt, PromptEn: task.PromptEn, State: task.State,
		SubmitTime: task.SubmitTime, StartTime: task.StartTime, FinishTime: task.FinishTime,
		Status: task.Status, Progress: task.Progress, Quota: task.Quota,
	}
	view.Buttons = publicMidjourneyButtons(task.Buttons)
	if task.Status == "FAILURE" {
		view.FailReason = "Task failed"
	}
	view.ImageUrl = midjourneyMediaURL(task.ImageUrl, task.ChannelId)
	view.VideoUrl = midjourneyMediaURL(task.VideoUrl, task.ChannelId)
	if task.VideoUrls != "" {
		var entries []json.RawMessage
		videos := make([]any, 0)
		if common.UnmarshalJsonStr(task.VideoUrls, &entries) == nil {
			for _, entry := range entries {
				var raw string
				if common.Unmarshal(entry, &raw) == nil {
					if local := midjourneyMediaURL(raw, task.ChannelId); local != "" {
						videos = append(videos, local)
					}
					continue
				}
				var video dto.ImgUrls
				if common.Unmarshal(entry, &video) == nil {
					if local := midjourneyMediaURL(video.Url, task.ChannelId); local != "" {
						videos = append(videos, dto.ImgUrls{Url: local})
					}
				}
			}
		} else {
			common.SysLog("Failed to decode public Midjourney video list")
		}
		encoded, _ := common.Marshal(videos)
		view.VideoUrls = string(encoded)
	}
	if task.Properties != "" {
		var properties dto.Properties
		if common.UnmarshalJsonStr(task.Properties, &properties) == nil {
			encoded, _ := common.Marshal(properties)
			view.Properties = string(encoded)
		} else {
			common.SysLog("Failed to decode public Midjourney properties")
		}
	}
	return view
}

// Buttons are protocol data, not an arbitrary provider metadata container.
// Preserve opaque action IDs and display values without copying extensions.
func publicMidjourneyButtons(raw string) string {
	if raw == "" {
		return ""
	}
	var entries []map[string]json.RawMessage
	if common.UnmarshalJsonStr(raw, &entries) != nil {
		common.SysLog("Failed to decode public Midjourney buttons")
		return ""
	}
	buttons := make([]map[string]any, 0, len(entries))
	for _, entry := range entries {
		button := make(map[string]any)
		for _, key := range []string{"customId", "label"} {
			var value *string
			if common.Unmarshal(entry[key], &value) == nil && value != nil {
				button[key] = *value
			}
		}
		for _, key := range []string{"type", "style"} {
			var number *int
			var text string
			if common.Unmarshal(entry[key], &number) == nil && number != nil {
				button[key] = *number
			} else if common.Unmarshal(entry[key], &text) == nil {
				if _, err := strconv.Atoi(text); err == nil {
					button[key] = text
				}
			}
		}
		var text *string
		if common.Unmarshal(entry["emoji"], &text) == nil && text != nil {
			button["emoji"] = *text
		} else {
			var source map[string]json.RawMessage
			if common.Unmarshal(entry["emoji"], &source) == nil && source != nil {
				emoji := make(map[string]any)
				for _, key := range []string{"id", "name"} {
					var value *string
					if common.Unmarshal(source[key], &value) == nil && value != nil {
						emoji[key] = *value
					}
				}
				var animated *bool
				if common.Unmarshal(source["animated"], &animated) == nil && animated != nil {
					emoji["animated"] = *animated
				}
				button["emoji"] = emoji
			}
		}
		buttons = append(buttons, button)
	}
	encoded, err := common.Marshal(buttons)
	if err != nil {
		return ""
	}
	return string(encoded)
}

// Existing encrypted media capabilities also deliver video bytes; no original
// address or credential is placed in the client's readable URL.
func midjourneyMediaURL(raw string, channelID int) string {
	if strings.TrimSpace(raw) == "" {
		return ""
	}
	local, err := BuildRelayImageURL(raw, channelID)
	if err != nil {
		common.SysLog("Failed to build public Midjourney media URL")
		return ""
	}
	return local
}

// WritePublicMidjourneyResponse is the last boundary for legacy MJ submit,
// upload, swap-face and seed replies. Persist/settle using the original
// response first; only this projection reaches the client.
func WritePublicMidjourneyResponse(c *gin.Context, status int, raw []byte) error {
	var source struct {
		Code       int             `json:"code"`
		Result     json.RawMessage `json:"result"`
		Properties json.RawMessage `json:"properties"`
	}
	if err := common.Unmarshal(raw, &source); err != nil {
		return err
	}
	accepted := status >= 200 && status < 300 && (source.Code == 1 || source.Code == 21 || source.Code == 22)
	public := map[string]any{"code": source.Code, "description": "", "result": "", "properties": nil}
	if !accepted {
		public["description"] = PublicMidjourneyErrorMessage(c, source.Code, "")
		c.JSON(status, public)
		return nil
	}
	var id string
	if common.Unmarshal(source.Result, &id) == nil {
		scheme, _, hasScheme := strings.Cut(id, ":")
		if hasScheme && (strings.EqualFold(scheme, "https") || strings.EqualFold(scheme, "http")) {
			public["result"] = midjourneyMediaURL(id, c.GetInt("channel_id"))
		} else {
			// Task IDs are opaque protocol values. The same value must reach
			// the client so fetch and follow-up actions can find the saved task.
			public["result"] = id
		}
	} else {
		var urls []string
		if common.Unmarshal(source.Result, &urls) == nil {
			projected := make([]string, 0, len(urls))
			for _, rawURL := range urls {
				if local := midjourneyMediaURL(rawURL, c.GetInt("channel_id")); local != "" {
					projected = append(projected, local)
				}
			}
			public["result"] = projected
		}
	}
	var sourceProperties map[string]json.RawMessage
	if len(source.Properties) > 0 && common.Unmarshal(source.Properties, &sourceProperties) != nil {
		// Optional vendor metadata must not turn an accepted, persisted task
		// into an error after settlement. Only object fields are projected.
		common.SysLog("Ignoring non-object public Midjourney response properties")
	}
	properties := make(map[string]any)
	var state string
	if common.Unmarshal(sourceProperties["status"], &state) == nil {
		switch state {
		case "NOT_START", "SUBMITTED", "QUEUED", "IN_PROGRESS", "SUCCESS", "FAILURE":
			properties["status"] = state
		}
	}
	var queue *uint64
	if common.Unmarshal(sourceProperties["numberOfQueues"], &queue) == nil && queue != nil {
		properties["numberOfQueues"] = *queue
	}
	var seed string
	if common.Unmarshal(sourceProperties["seed"], &seed) == nil {
		if _, err := strconv.ParseUint(seed, 10, 64); err == nil {
			properties["seed"] = seed
		}
	}
	for _, key := range []string{"imageUrl", "videoUrl"} {
		var rawURL string
		if common.Unmarshal(sourceProperties[key], &rawURL) == nil && rawURL != "" {
			properties[key] = midjourneyMediaURL(rawURL, c.GetInt("channel_id"))
		}
	}
	if len(properties) > 0 {
		public["properties"] = properties
	}
	c.JSON(status, public)
	return nil
}

// PublicMidjourneyErrorMessage accepts a small local business vocabulary.
// Arbitrary provider prose and transport errors remain in internal diagnostics.
func PublicMidjourneyErrorMessage(c *gin.Context, code int, description string) string {
	switch description {
	case "prompt_is_required", "task_id_is_required", "action_is_required", "index_is_required", "content_is_required",
		"task_not_found", "task_no_found", "task_status_not_success", "quota_not_enough",
		"invalid_request", "custom_id_is_required", "unknown_action", "index_parse_failed", "content_parse_failed",
		"bind_request_body_failed", "sour_base64_and_target_base64_is_required":
		return description
	}
	message := "The model service could not complete the request. Please try again later."
	switch code {
	case 23, 30:
		message = "The model service is busy. Please try again later."
	case 24:
		message = "content moderation failed"
	}
	return LocalizePublicRelayMessage(c, message)
}
