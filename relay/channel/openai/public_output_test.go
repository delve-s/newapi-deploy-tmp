package openai

import (
	"encoding/json"
	"errors"
	"net/http"
	"net/url"
	"strings"
	"testing"

	"github.com/QuantumNous/new-api/common"
	"github.com/QuantumNous/new-api/constant"
	"github.com/QuantumNous/new-api/relay/helper"
	"github.com/QuantumNous/new-api/relaykit/dto"
	"github.com/QuantumNous/new-api/relaykit/types"
	"github.com/QuantumNous/new-api/service"
	"github.com/QuantumNous/new-api/setting/system_setting"
	"github.com/stretchr/testify/require"
)

func TestPublicRelayOutputPreservesContentAndUsage(t *testing.T) {
	previousTimeout, previousSecret, previousAddress := constant.StreamingTimeout, common.CryptoSecret, system_setting.ServerAddress
	constant.StreamingTimeout, common.CryptoSecret, system_setting.ServerAddress = 30, "public-output-test-secret", "https://gateway.invalid"
	t.Cleanup(func() {
		constant.StreamingTimeout, common.CryptoSecret, system_setting.ServerAddress = previousTimeout, previousSecret, previousAddress
	})
	const content = "Read https://supplier.invalid/docs; provider_metadata is valid prose"
	for _, mode := range []string{"chat", "responses", "sse", "responses-sse", "image-sse-error"} {
		t.Run(mode, func(t *testing.T) {
			body := `{"id":"reply-1","object":"chat.completion","model":"private-route","choices":[{"index":0,"message":{"role":"assistant","content":"` + content + `","tool_calls":[{"id":"call-1","type":"function","function":{"name":"lookup","arguments":"{\"url\":\"https://supplier.invalid/tool\"}"}}]},"finish_reason":"tool_calls"}],"usage":{"prompt_tokens":2,"completion_tokens":1,"total_tokens":3},"provider_metadata":{"url":"https://supplier.invalid"}}`
			if mode == "responses" {
				body = `{"id":"resp-1","object":"response","model":"private-route","output":[{"type":"message","content":[{"type":"output_text","text":"` + content + `"}]}],"usage":{"input_tokens":2,"output_tokens":1,"total_tokens":3},"provider_metadata":{"url":"https://supplier.invalid"}}`
			}
			if mode == "responses-sse" {
				body = "data: {\"type\":\"response.failed\",\"response\":{\"id\":\"resp-1\",\"model\":\"private-route\",\"error\":{\"message\":\"SUPPLIER https://supplier.invalid\",\"code\":\"SUPPLIER\"}}}\n\ndata: [DONE]\n\n"
			}
			if mode == "image-sse-error" {
				body = "data: {\"type\":\"error\",\"error\":{\"message\":\"SUPPLIER https://supplier.invalid\",\"type\":\"SUPPLIER\",\"metadata\":{\"origin\":\"secret\"}}}\n\ndata: [DONE]\n\n"
			}
			c, rec, resp, info := newResponsesChatTestContext(t, body, strings.Contains(mode, "sse"))
			c.Set("original_model", "public-N06")
			info.OriginModelName = "public-N06"
			resp.Header.Set("X-Provider-Origin", "supplier.invalid")
			resp.Header.Set("Set-Cookie", "provider=secret")
			resp.Header.Set("Location", "https://supplier.invalid")
			resp.Header.Set("Content-Type", "application/json")
			switch mode {
			case "chat":
				_, err := OpenaiHandler(c, info, resp)
				require.Nil(t, err)
			case "responses":
				_, err := OaiResponsesHandler(c, info, resp)
				require.Nil(t, err)
			case "sse":
				require.NoError(t, sendStreamData(c, info, body, false, false))
			case "responses-sse":
				_, err := OaiResponsesStreamHandler(c, info, resp)
				require.Nil(t, err)
			case "image-sse-error":
				resp.Header.Set("Content-Type", "text/event-stream")
				_, err := OpenaiImageStreamHandler(c, info, resp)
				require.Nil(t, err)
			}
			got := rec.Body.String()
			require.NotContains(t, got, "private-route")
			require.NotContains(t, got, `"provider_metadata"`)
			require.NotContains(t, got, "SUPPLIER")
			for _, key := range []string{"X-Provider-Origin", "Set-Cookie", "Location"} {
				require.Empty(t, rec.Header().Get(key))
			}
			if mode == "image-sse-error" || mode == "responses-sse" {
				require.NotContains(t, got, "supplier.invalid")
				return
			}
			require.Contains(t, got, "public-N06")
			require.Contains(t, got, content)
			require.Contains(t, got, `"total_tokens":3`)
			if mode != "responses" {
				require.Contains(t, got, `"name":"lookup"`)
				require.Contains(t, got, "https://supplier.invalid/tool")
			}
		})
	}
}

func TestPublicImageOutputReturnsOpaqueUsableURL(t *testing.T) {
	previousSecret, previousAddress := common.CryptoSecret, system_setting.ServerAddress
	common.CryptoSecret, system_setting.ServerAddress = "image-output-test-secret", "https://gateway.invalid"
	t.Cleanup(func() { common.CryptoSecret, system_setting.ServerAddress = previousSecret, previousAddress })
	body := `{"created":1,"data":[{"url":"https://supplier.invalid/image.png?signature=secret","revised_prompt":"keep this"}],"provider_metadata":{"origin":"private"}}`
	c, rec, resp, info := newImageTestContext(t, body, "application/json", false)
	c.Set("channel_id", 42)
	_, err := OpenaiImageHandler(c, info, resp)
	require.Nil(t, err)
	var output struct {
		Data []struct {
			URL           string `json:"url"`
			RevisedPrompt string `json:"revised_prompt"`
		} `json:"data"`
	}
	require.NoError(t, common.Unmarshal(rec.Body.Bytes(), &output))
	require.Len(t, output.Data, 1)
	u, parseErr := url.Parse(output.Data[0].URL)
	require.NoError(t, parseErr)
	require.Equal(t, "gateway.invalid", u.Host)
	require.Contains(t, u.Path, "/v1/images/content/")
	require.NotContains(t, rec.Body.String(), "supplier.invalid")
	require.NotContains(t, rec.Body.String(), "signature=secret")
	require.NotContains(t, rec.Body.String(), "provider_metadata")
	require.Equal(t, "keep this", output.Data[0].RevisedPrompt)
}

func TestPublicUpstreamErrorsExcludeAllDiagnosticFields(t *testing.T) {
	original := types.OpenAIError{Message: "SUPPLIER see https://secondary.invalid/docs", Type: "supplier.invalid", Param: "supplier.invalid", Code: "supplier.invalid", Metadata: json.RawMessage(`{"origin":"https://supplier.invalid"}`)}
	err := types.WithOpenAIError(original, http.StatusBadGateway)
	public := err.ToOpenAIError("https://supplier.invalid")
	encoded, marshalErr := common.Marshal(public)
	require.NoError(t, marshalErr)
	require.NotContains(t, string(encoded), "SUPPLIER")
	require.NotContains(t, string(encoded), "supplier.invalid")
	require.NotContains(t, string(encoded), "secondary.invalid")
	require.Empty(t, public.Metadata)
	require.Equal(t, original.Metadata, err.Metadata, "internal diagnostics must remain available")
	claude, marshalErr := common.Marshal(err.ToClaudeError())
	require.NoError(t, marshalErr)
	require.NotContains(t, string(claude), "supplier.invalid")
}

func TestPublicStreamErrorsAreNotConfusedWithGeneratedJSON(t *testing.T) {
	c, rec, _, _ := newResponsesChatTestContext(t, "", true)
	content := `{"error":{"message":"https://supplier.invalid is an example"}}`
	chunk, err := common.Marshal(map[string]any{"choices": []any{map[string]any{"delta": map[string]any{"content": content}}}})
	require.NoError(t, err)
	require.NoError(t, helper.StringData(c, string(chunk)))
	require.Contains(t, rec.Body.String(), "https://supplier.invalid is an example")
}

func TestPublicRelayNativeProtocolsAndImageBoundaries(t *testing.T) {
	for _, tc := range []struct {
		name, path, body, keep string
		reject                 bool
	}{
		{name: "gemini", path: "/v1beta/models/public-N:generateContent", body: `{"modelVersion":"private-route","candidates":[{"content":{"parts":[{"text":"citation https://supplier.invalid/docs"}]}}],"usageMetadata":{"totalTokenCount":3},"provider_metadata":"private","modelVersion candidates":"private"}`, keep: "citation https://supplier.invalid/docs"},
		{name: "claude", path: "/v1/messages", body: `{"type":"message_start","message":{"type":"message","model":"private-route","content":[],"usage":{"input_tokens":3},"provider_metadata":"private"},"provider_metadata":"private"}`, keep: `"input_tokens":3`},
		{name: "inline image", path: "/v1/images/generations", body: `{"data":[{"url":"data:image/png;base64,AAAA"}]}`, keep: "data:image/png;base64,AAAA"},
		{name: "malformed image", path: "/v1/images/generations", body: `{"data":["https://supplier.invalid/image"]}`, reject: true},
	} {
		t.Run(tc.name, func(t *testing.T) {
			c, _, _, _ := newImageTestContext(t, "", "application/json", false)
			c.Request.URL.Path = tc.path
			c.Set("original_model", "public-N")
			output, err := service.PublicRelayPayload(c, []byte(tc.body))
			if tc.reject {
				require.Error(t, err)
				require.Empty(t, output)
				return
			}
			require.NoError(t, err)
			require.Contains(t, string(output), tc.keep)
			require.NotContains(t, string(output), "private-route")
			require.NotContains(t, string(output), "provider_metadata")
			require.NotContains(t, string(output), "modelVersion candidates")
			if tc.name == "gemini" || tc.name == "claude" {
				require.Contains(t, string(output), "public-N")
			}
		})
	}
}

func TestPublicImageJSONStreamRejectsInvalidDeliveryBeforeWriting(t *testing.T) {
	before := system_setting.TaskPublicAddress
	system_setting.TaskPublicAddress = "not-an-absolute-url"
	t.Cleanup(func() { system_setting.TaskPublicAddress = before })
	c, recorder, resp, info := newImageTestContext(t, `{"data":[{"url":"https://supplier.invalid/image.png"}]}`, "application/json", true)
	_, apiError := OpenaiImageStreamHandler(c, info, resp)
	require.NotNil(t, apiError)
	require.Empty(t, recorder.Body.String(), "no successful image or DONE may be written")
}

func TestPublicResponsesEventsKeepProtocolPayloads(t *testing.T) {
	for _, body := range []string{
		`{"type":"response.function_call_arguments.done","item_id":"call-1","arguments":"{\"url\":\"https://supplier.invalid/tool\"}","name":"lookup"}`,
		`{"type":"response.custom_tool_call_input.done","item_id":"call-1","input":"https://supplier.invalid/input"}`,
		`{"type":"response.output_text.annotation.added","annotation_index":1,"annotation":{"type":"url_citation","url":"https://supplier.invalid/docs"}}`,
		`{"type":"response.image_generation_call.partial_image","partial_image_index":0,"partial_image_b64":"AAAA"}`,
		`{"type":"response.refusal.done","refusal":"Cannot complete this request"}`,
		`{"type":"response.audio_transcript.done","transcript":"hello"}`,
		`{"type":"response.code_interpreter_call_code.done","code":"print(1)"}`,
	} {
		c, recorder, _, _ := newResponsesChatTestContext(t, "", true)
		var event struct {
			Type string `json:"type"`
		}
		require.NoError(t, common.Unmarshal([]byte(body), &event))
		require.NoError(t, helper.ResponseChunkData(c, dto.ResponsesStreamResponse{Type: event.Type}, body))
		lines := strings.Split(recorder.Body.String(), "\n")
		var data string
		for _, line := range lines {
			if strings.HasPrefix(line, "data: ") {
				data = strings.TrimPrefix(line, "data: ")
			}
		}
		require.JSONEq(t, body, data)
	}
}

func TestPublicTransportErrorsKeepDiagnosticsInternal(t *testing.T) {
	for _, code := range []types.ErrorCode{types.ErrorCodeDoRequestFailed, types.ErrorCodeAwsInvokeError, types.ErrorCodeChannelAwsClientError, types.ErrorCodeReadResponseBodyFailed, types.ErrorCodeBadResponseStatusCode} {
		apiError := types.NewOpenAIError(errors.New("SUPPLIER SDK see https://secondary.invalid/support"), code, http.StatusBadGateway)
		for _, public := range []any{apiError.ToOpenAIError("https://api.supplier.invalid"), apiError.ToClaudeError("https://api.supplier.invalid")} {
			encoded, err := common.Marshal(public)
			require.NoError(t, err)
			require.NotContains(t, string(encoded), "secondary.invalid")
			require.NotContains(t, string(encoded), "SUPPLIER")
		}
		require.Contains(t, apiError.Error(), "SUPPLIER", "administrator diagnostics remain unchanged")
	}
	local := types.NewOpenAIError(errors.New("messages must not be empty"), types.ErrorCodeBadRequestBody, http.StatusBadRequest)
	require.Equal(t, "messages must not be empty", local.ToOpenAIError().Message)
}

func TestPublicImageSSEProjectionFailureDoesNotPretendDelivery(t *testing.T) {
	before, timeout := system_setting.TaskPublicAddress, constant.StreamingTimeout
	system_setting.TaskPublicAddress, constant.StreamingTimeout = "not-an-absolute-url", 30
	t.Cleanup(func() { system_setting.TaskPublicAddress, constant.StreamingTimeout = before, timeout })
	c, recorder, resp, info := newImageTestContext(t, "data: {\"type\":\"image_generation.completed\",\"url\":\"https://supplier.invalid/image.png\"}\n\ndata: [DONE]\n\n", "text/event-stream", true)
	_, apiError := OpenaiImageStreamHandler(c, info, resp)
	require.NotNil(t, apiError)
	require.True(t, types.IsSkipRetryError(apiError), "the already submitted generation must not be sent twice")
	require.NotContains(t, recorder.Body.String(), "[DONE]")
	require.NotContains(t, recorder.Body.String(), "supplier.invalid")
}

func TestPublicImageSSEPartialDeliveryKeepsConsumptionAndReportsFailure(t *testing.T) {
	before, timeout := system_setting.TaskPublicAddress, constant.StreamingTimeout
	system_setting.TaskPublicAddress, constant.StreamingTimeout = "not-an-absolute-url", 30
	t.Cleanup(func() { system_setting.TaskPublicAddress, constant.StreamingTimeout = before, timeout })
	body := "data: {\"type\":\"image_generation.partial_image\",\"partial_image_b64\":\"AAAA\"}\n\ndata: {\"type\":\"image_generation.completed\",\"url\":\"https://supplier.invalid/image.png\"}\n\ndata: [DONE]\n\n"
	c, recorder, resp, info := newImageTestContext(t, body, "text/event-stream", true)
	_, apiError := OpenaiImageStreamHandler(c, info, resp)
	require.Nil(t, apiError, "partially delivered media keeps the usual consumption path")
	require.Contains(t, recorder.Body.String(), "AAAA")
	require.Contains(t, recorder.Body.String(), `"type":"error"`)
	require.NotContains(t, recorder.Body.String(), "supplier.invalid")
	require.NotContains(t, recorder.Body.String(), "[DONE]")
}

func TestPublicRelayErrorLanguage(t *testing.T) {
	for _, tc := range []struct{ lang, want string }{
		{"en", "context limit"},
		{"zh-CN", "上下文限制"},
		{"zh-TW", "上下文限制"},
	} {
		t.Run(tc.lang, func(t *testing.T) {
			c, rec, _, _ := newResponsesChatTestContext(t, "", true)
			c.Request.Header.Set("Accept-Language", tc.lang)
			require.NoError(t, helper.StringData(c, `{"type":"error","code":"context_length_exceeded","message":"SUPPLIER https://secondary.invalid"}`))
			require.NotContains(t, rec.Body.String(), "secondary.invalid")
			// Exercise a status-classified failure through the host JSON projection.
			output, err := service.PublicRelayPayload(c, []byte(`{"error":{"code":"context_length_exceeded"}}`))
			require.NoError(t, err)
			require.Contains(t, string(output), tc.want)
		})
	}
}
