package relayconvert

import (
	"context"
	"encoding/json"
	"testing"

	"github.com/QuantumNous/new-api/relaykit/dto"
	"github.com/QuantumNous/new-api/relaykit/relayconvert/convmeta"
	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

func TestChatToClaudeMapsResponseFormat(t *testing.T) {
	maxTokens := uint(32)
	got, err := OpenAIChatRequestToClaudeMessages(context.Background(), &convmeta.Values{}, dto.GeneralOpenAIRequest{
		Model:     "claude-test",
		Messages:  []dto.Message{{Role: "user", Content: "hello"}},
		MaxTokens: &maxTokens,
		ResponseFormat: &dto.ResponseFormat{
			Type:       "json_schema",
			JsonSchema: []byte(`{"name":"answer","schema":{"type":"object","properties":{"answer":{"type":"string"}},"required":["answer"]}}`),
		},
	})
	require.NoError(t, err)
	var cfg struct {
		Format struct {
			Type   string         `json:"type"`
			Schema map[string]any `json:"schema"`
		} `json:"format"`
	}
	require.NoError(t, json.Unmarshal(got.OutputConfig, &cfg))
	assert.Equal(t, "json_schema", cfg.Format.Type)
	assert.Contains(t, cfg.Format.Schema, "properties")
}

func TestResponsesToClaudeMapsTextFormat(t *testing.T) {
	maxTokens := uint(32)
	got, err := OpenAIResponsesRequestToClaudeMessages(context.Background(), &convmeta.Values{}, &dto.OpenAIResponsesRequest{
		Model:           "claude-test",
		Input:           []byte(`"hello"`),
		MaxOutputTokens: &maxTokens,
		Text:            []byte(`{"format":{"type":"json_schema","name":"answer","schema":{"type":"object","properties":{"answer":{"type":"string"}},"required":["answer"]}}}`),
	})
	require.NoError(t, err)
	var cfg struct {
		Format struct {
			Type   string         `json:"type"`
			Schema map[string]any `json:"schema"`
		} `json:"format"`
	}
	require.NoError(t, json.Unmarshal(got.OutputConfig, &cfg))
	assert.Equal(t, "json_schema", cfg.Format.Type)
	assert.Contains(t, cfg.Format.Schema, "properties")
}
