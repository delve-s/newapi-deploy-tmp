package claude

import (
	"encoding/json"
	"testing"

	"github.com/QuantumNous/new-api/relaykit/dto"
	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

func TestApplyStructuredOutputMergesFormat(t *testing.T) {
	req := &dto.ClaudeRequest{OutputConfig: []byte(`{"effort":"high"}`)}
	err := ApplyStructuredOutput(req, &dto.ResponseFormat{
		Type:       "json_schema",
		JsonSchema: []byte(`{"name":"answer","schema":{"type":"object","properties":{"answer":{"type":"string"}},"required":["answer"]},"strict":true}`),
	})
	require.NoError(t, err)

	var cfg struct {
		Effort string `json:"effort"`
		Format struct {
			Type   string         `json:"type"`
			Schema map[string]any `json:"schema"`
		} `json:"format"`
	}
	require.NoError(t, json.Unmarshal(req.OutputConfig, &cfg))
	assert.Equal(t, "high", cfg.Effort)
	assert.Equal(t, "json_schema", cfg.Format.Type)
	assert.Equal(t, "string", cfg.Format.Schema["properties"].(map[string]any)["answer"].(map[string]any)["type"])
}

func TestApplyStructuredOutputIgnoresJSONObject(t *testing.T) {
	req := &dto.ClaudeRequest{}
	require.NoError(t, ApplyStructuredOutput(req, &dto.ResponseFormat{Type: "json_object"}))
	assert.Empty(t, req.OutputConfig)
}

func TestApplyStructuredOutputRejectsNonObjectSchema(t *testing.T) {
	req := &dto.ClaudeRequest{}
	err := ApplyStructuredOutput(req, &dto.ResponseFormat{
		Type:       "json_schema",
		JsonSchema: []byte(`{"name":"answer","schema":"not-an-object"}`),
	})
	require.Error(t, err)
	assert.Contains(t, err.Error(), "must be a JSON object")
	assert.Empty(t, req.OutputConfig)
}

func TestApplyStructuredOutputNoop(t *testing.T) {
	req := &dto.ClaudeRequest{OutputConfig: []byte(`{"effort":"low"}`)}
	require.NoError(t, ApplyStructuredOutput(req, nil))
	require.NoError(t, ApplyStructuredOutput(req, &dto.ResponseFormat{Type: "text"}))
	assert.JSONEq(t, `{"effort":"low"}`, string(req.OutputConfig))
}
