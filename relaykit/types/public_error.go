package types

import (
	"fmt"
	"strings"
)

// PublicUpstreamError retains actionable protocol categories, never provider
// prose or diagnostic fields. The original NewAPIError remains unchanged.
func PublicUpstreamError(original OpenAIError, status int) OpenAIError {
	code := fmt.Sprint(original.Code)
	result := OpenAIError{Message: "The model service could not complete the request. Please try again later.", Type: "api_error", Code: "upstream_error"}
	switch code {
	case "content_moderation_failed", "content_policy_violation", "content_filter", "moderation_blocked":
		result.Message, result.Type, result.Code = "content moderation failed", "invalid_request_error", "content_moderation_failed"
	case "context_length_exceeded", "max_tokens_exceeded":
		result.Message, result.Type, result.Code = "The input exceeds this model's context limit.", "invalid_request_error", "context_length_exceeded"
	case "model_not_found":
		result.Message, result.Type, result.Code = "The requested model is currently unavailable.", "not_found_error", "model_not_found"
	case "rate_limit_exceeded", "rate_limit_error":
		result.Message, result.Type, result.Code = "The model service is busy. Please try again later.", "rate_limit_error", "rate_limit_exceeded"
	default:
		switch status {
		case 429:
			result.Message, result.Type, result.Code = "The model service is busy. Please try again later.", "rate_limit_error", "rate_limit_exceeded"
		case 400, 422:
			result.Message, result.Type, result.Code = "The model service rejected the request. Please check the input.", "invalid_request_error", "invalid_request_error"
		}
		// A normalized public error may pass through both the error renderer and
		// the shared stream writer; keep that safe, actionable category stable.
		if strings.EqualFold(original.Type, "rate_limit_error") {
			result.Message, result.Type, result.Code = "The model service is busy. Please try again later.", "rate_limit_error", "rate_limit_exceeded"
		}
	}
	return result
}
