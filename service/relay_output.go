package service

import (
	"bytes"
	"encoding/json"
	"slices"
	"strings"

	"github.com/QuantumNous/new-api/common"
	"github.com/QuantumNous/new-api/constant"
	"github.com/QuantumNous/new-api/i18n"
	"github.com/QuantumNous/new-api/relaykit/types"
	"github.com/gin-gonic/gin"
)

// PublicRelayPayload projects protocol envelopes, never generated text, tool
// arguments or citations. Accounting continues to consume the original bytes.
func PublicRelayPayload(c *gin.Context, data []byte) ([]byte, error) {
	var payload map[string]json.RawMessage
	if common.Unmarshal(data, &payload) != nil || payload == nil {
		return data, nil // [DONE], plain transcription and binary responses.
	}
	if err := projectRelayEnvelope(c, payload, ""); err != nil {
		return nil, err
	}
	public, err := common.Marshal(payload)
	if err == nil && sameRelayJSON(data, public) {
		return data, nil
	}
	return public, err
}

func projectRelayEnvelope(c *gin.Context, p map[string]json.RawMessage, kind string) error {
	var event, object string
	_ = common.Unmarshal(p["type"], &event)
	_ = common.Unmarshal(p["object"], &object)
	if raw := p["error"]; len(raw) > 0 && string(raw) != "null" {
		var original types.OpenAIError
		if common.Unmarshal(raw, &original) != nil {
			original.Message = "Model service error"
		}
		public := types.PublicUpstreamError(original, 502)
		public.Message = LocalizePublicRelayMessage(c, public.Message)
		p["error"], _ = common.Marshal(public)
	}
	if event == "error" || event == "upstream_error" || (len(p["error"]) > 0 && string(p["error"]) != "null" && kind != "response" && object != "response" && len(p["choices"]) == 0 && len(p["output"]) == 0 && !strings.HasPrefix(event, "response.")) {
		if len(p["error"]) == 0 {
			var original types.OpenAIError
			raw, _ := common.Marshal(p)
			_ = common.Unmarshal(raw, &original)
			public := types.PublicUpstreamError(original, 502)
			p["message"], _ = common.Marshal(LocalizePublicRelayMessage(c, public.Message))
			p["code"], _ = common.Marshal(public.Code)
		} else {
			delete(p, "message")
			delete(p, "code")
		}
		if event != "" {
			p["type"] = json.RawMessage(`"error"`)
		}
		keepRelayFields(p, "type message code error sequence_number index")
		return nil
	}
	model := common.GetContextKeyString(c, constant.ContextKeyOriginalModel)
	if len(p["model"]) > 0 && model != "" {
		p["model"], _ = common.Marshal(model)
	}
	if len(p["modelVersion"]) > 0 && model != "" {
		p["modelVersion"], _ = common.Marshal(model)
	}
	switch {
	case len(p["choices"]) > 0:
		keepRelayFields(p, "id object created model choices usage service_tier")
		var choices []map[string]json.RawMessage
		if common.Unmarshal(p["choices"], &choices) == nil {
			for _, choice := range choices {
				keepRelayFields(choice, "index message delta text logprobs finish_reason content_filter_results")
				for _, key := range []string{"message", "delta"} {
					var message map[string]json.RawMessage
					if common.Unmarshal(choice[key], &message) == nil && message != nil {
						keepRelayFields(message, "role content refusal tool_calls function_call reasoning_content reasoning audio annotations")
						choice[key], _ = common.Marshal(message)
					}
				}
			}
			p["choices"], _ = common.Marshal(choices)
		}
	case kind == "response" || object == "response" || len(p["output"]) > 0 || strings.HasPrefix(event, "response."):
		// Response IDs and item IDs are protocol state (continuations/tool calls).
		// Preserve them; arbitrary vendor metadata is not part of that state.
		keepRelayFields(p, "id object type created_at completed_at status error incomplete_details model output output_text usage parallel_tool_calls previous_response_id instructions max_output_tokens max_tool_calls reasoning temperature text tool_choice tools top_p truncation store background service_tier safety_identifier prompt_cache_key prompt_cache_retention sequence_number output_index content_index summary_index item_id item part delta text_index logprobs obfuscation response arguments input name annotation annotation_index partial_image_b64 partial_image_index refusal transcript code")
		if raw := p["response"]; len(raw) > 0 && string(raw) != "null" {
			var response map[string]json.RawMessage
			if common.Unmarshal(raw, &response) == nil && response != nil {
				if err := projectRelayEnvelope(c, response, "response"); err != nil {
					return err
				}
				p["response"], _ = common.Marshal(response)
			}
		}
	case len(p["candidates"]) > 0 || len(p["modelVersion"]) > 0:
		keepRelayFields(p, "candidates usageMetadata modelVersion promptFeedback responseId")
	case object == "message" || event == "message" || strings.HasPrefix(event, "message_") || strings.HasPrefix(event, "content_block_"):
		keepRelayFields(p, "id type role content model stop_reason stop_sequence usage message index content_block delta input_transformations")
		if raw := p["message"]; len(raw) > 0 {
			var message map[string]json.RawMessage
			if common.Unmarshal(raw, &message) == nil && message != nil {
				if err := projectRelayEnvelope(c, message, ""); err != nil {
					return err
				}
				p["message"], _ = common.Marshal(message)
			}
		}
	case strings.HasPrefix(event, "image_generation.") || strings.HasPrefix(event, "image_edit.") || (c.Request != nil && strings.Contains(c.Request.URL.Path, "/images/")):
		keepRelayFields(p, "type created created_at data usage model background output_format quality size moderation b64_json partial_image_b64 partial_image_index url revised_prompt")
		if err := projectRelayImageURL(c, p); err != nil {
			return err
		}
		if raw := p["data"]; len(raw) > 0 {
			var items []map[string]json.RawMessage
			objectData := false
			if common.Unmarshal(raw, &items) != nil {
				var item map[string]json.RawMessage
				if common.Unmarshal(raw, &item) != nil || item == nil {
					return ErrRelayImageAccess
				}
				items = []map[string]json.RawMessage{item}
				objectData = true
			}
			for _, item := range items {
				keepRelayFields(item, "url b64_json revised_prompt")
				if err := projectRelayImageURL(c, item); err != nil {
					return err
				}
			}
			if items != nil {
				if objectData {
					p["data"], _ = common.Marshal(items[0])
				} else {
					p["data"], _ = common.Marshal(items)
				}
			}
		}
	}
	return nil
}

// Avoid reformatting untouched frames: callers may preserve SSE signatures or
// match a terminal frame before closing the connection. Scalars (including
// large base64 images) compare without decoding or copying their contents.
func sameRelayJSON(left, right []byte) bool {
	left, right = bytes.TrimSpace(left), bytes.TrimSpace(right)
	if bytes.Equal(left, right) {
		return true
	}
	if len(left) == 0 || len(right) == 0 || left[0] != right[0] {
		return false
	}
	switch left[0] {
	case '{':
		var a, b map[string]json.RawMessage
		if common.Unmarshal(left, &a) != nil || common.Unmarshal(right, &b) != nil || len(a) != len(b) {
			return false
		}
		for k, v := range a {
			if !sameRelayJSON(v, b[k]) {
				return false
			}
		}
		return true
	case '[':
		var a, b []json.RawMessage
		if common.Unmarshal(left, &a) != nil || common.Unmarshal(right, &b) != nil || len(a) != len(b) {
			return false
		}
		for i := range a {
			if !sameRelayJSON(a[i], b[i]) {
				return false
			}
		}
		return true
	default:
		return false
	}
}

func keepRelayFields(payload map[string]json.RawMessage, fields string) {
	allowed := strings.Fields(fields)
	for key := range payload {
		if !slices.Contains(allowed, key) {
			delete(payload, key)
		}
	}
}

func projectRelayImageURL(c *gin.Context, image map[string]json.RawMessage) error {
	var raw string
	if common.Unmarshal(image["url"], &raw) != nil || raw == "" || strings.HasPrefix(raw, "data:image/") {
		return nil
	}
	// MinIO public links already serve the image directly; the gateway proxy
	// would only add indirection and overwrite the intended short-lived URL.
	if IsMinIOPublicURL(raw) {
		return nil
	}
	proxyURL, err := BuildRelayImageURL(raw, common.GetContextKeyInt(c, constant.ContextKeyChannelId))
	if err != nil {
		return err
	}
	image["url"], _ = common.Marshal(proxyURL)
	return nil
}

// LocalizePublicRelayMessage translates only the fixed public error vocabulary.
// Provider prose and ordinary generated content never enter translation.
func LocalizePublicRelayMessage(c *gin.Context, message string) string {
	var key string
	switch message {
	case "The model service could not complete the request. Please try again later.":
		key = i18n.MsgRelayPublicServiceError
	case "The model service rejected the request. Please check the input.":
		key = i18n.MsgRelayPublicInputRejected
	case "The input exceeds this model's context limit.":
		key = i18n.MsgRelayPublicContextLimit
	case "The requested model is currently unavailable.":
		key = i18n.MsgRelayPublicModelUnavailable
	case "The model service is busy. Please try again later.":
		key = i18n.MsgRelayPublicServiceBusy
	case "content moderation failed":
		key = i18n.MsgRelayPublicModerationFailed
	default:
		return message
	}
	if err := i18n.Init(); err != nil {
		return message
	}
	return i18n.T(c, key)
}
