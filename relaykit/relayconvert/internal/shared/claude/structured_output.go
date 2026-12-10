package claude

import (
	"encoding/json"
	"fmt"

	"github.com/QuantumNous/new-api/relaykit/dto"
	kitutil "github.com/QuantumNous/new-api/relaykit/relayconvert/kitutil"
)

// ApplyStructuredOutput maps an OpenAI response_format onto Claude's
// output_config.format. The current Anthropic Messages API carries structured
// output there; output_format is deprecated and requires a beta header, so it
// is not emitted by default. Existing output_config keys (for example effort)
// are preserved.
//
// responseFormat.JsonSchema may be either the OpenAI Chat json_schema object
// ({name,schema,strict}) or the Responses text.format object
// ({type,name,schema,strict}); both carry the schema under "schema".
func ApplyStructuredOutput(req *dto.ClaudeRequest, responseFormat *dto.ResponseFormat) error {
	if req == nil || responseFormat == nil {
		return nil
	}
	switch responseFormat.Type {
	case "", "text":
		return nil
	case "json_schema":
		if len(responseFormat.JsonSchema) == 0 {
			return fmt.Errorf("response_format.json_schema is required")
		}
		var wrapper struct {
			Schema json.RawMessage `json:"schema"`
		}
		if err := kitutil.Unmarshal(responseFormat.JsonSchema, &wrapper); err != nil {
			return fmt.Errorf("invalid response_format.json_schema: %w", err)
		}
		if len(wrapper.Schema) == 0 || !json.Valid(wrapper.Schema) {
			return fmt.Errorf("response_format.json_schema.schema is required")
		}
		if kitutil.GetJsonType(wrapper.Schema) != "object" {
			return fmt.Errorf("response_format.json_schema.schema must be a JSON object")
		}
		format, err := kitutil.Marshal(map[string]any{
			"type":   "json_schema",
			"schema": wrapper.Schema,
		})
		if err != nil {
			return fmt.Errorf("failed to encode Claude output_config.format: %w", err)
		}
		return mergeOutputConfigFormat(req, format)
	case "json_object":
		// Claude structured outputs require a JSON schema; json_object carries
		// none. Leave the request unchanged so existing clients keep their
		// current prompt-based JSON behavior instead of failing.
		return nil
	default:
		return nil
	}
}

func mergeOutputConfigFormat(req *dto.ClaudeRequest, format json.RawMessage) error {
	outputConfig := make(map[string]json.RawMessage)
	if len(req.OutputConfig) > 0 {
		if kitutil.GetJsonType(req.OutputConfig) == "null" {
			req.OutputConfig = nil
		} else {
			if kitutil.GetJsonType(req.OutputConfig) != "object" {
				return fmt.Errorf("Claude output_config must be a JSON object")
			}
			if err := kitutil.Unmarshal(req.OutputConfig, &outputConfig); err != nil {
				return fmt.Errorf("invalid Claude output_config: %w", err)
			}
			if outputConfig == nil {
				outputConfig = make(map[string]json.RawMessage)
			}
		}
	}
	outputConfig["format"] = format
	encoded, err := kitutil.Marshal(outputConfig)
	if err != nil {
		return fmt.Errorf("failed to marshal Claude output_config: %w", err)
	}
	req.OutputConfig = encoded
	return nil
}
