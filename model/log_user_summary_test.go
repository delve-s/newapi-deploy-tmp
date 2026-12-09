package model

import (
	"os"
	"regexp"
	"strings"
	"testing"

	"github.com/QuantumNous/new-api/common"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

func formattedErrorLog(content string) *Log {
	logs := []*Log{{Type: LogTypeError, Content: content, Other: common.MapToJsonStr(map[string]any{"status_code": "403", "error_code": "bad_response_status_code", "admin_info": map[string]any{"channel_id": 64}})}}
	formatUserLogs(logs, 0)
	return logs[0]
}

func TestFormatUserLogShowsGatewayQuotaReason(t *testing.T) {
	cases := []struct {
		name     string
		content  string
		contains []string
	}{
		{"pre-consume en", "status_code=403, Not enough quota to pre-consume for this request: ¥0.221178 remaining, ¥0.572000 required", []string{"Insufficient balance", "¥0.221178", "¥0.572000"}},
		{"pre-consume zh-CN", "status_code=403, 预扣费额度失败, 用户剩余额度: ¥0.221178, 需要预扣费额度: ¥0.572000", []string{"Insufficient balance", "¥0.221178", "¥0.572000"}},
		{"pre-consume zh-TW", "status_code=403, 預扣費額度失敗，使用者剩餘額度：¥0.221178，需要預扣費額度：¥0.572000", []string{"Insufficient balance", "¥0.221178", "¥0.572000"}},
		{"user quota en", "status_code=403, Insufficient user quota, remaining quota: ¥0.000000", []string{"Insufficient balance", "¥0.000000"}},
		{"user quota zh-CN", "status_code=403, 用户额度不足, 剩余额度: ¥0.000000", []string{"Insufficient balance", "¥0.000000"}},
		{"token quota", "status_code=403, token quota is not enough, token remain quota: ¥0.187346, need quota: ¥0.462024", []string{"Token quota exhausted", "¥0.187346", "¥0.462024"}},
		{"usd amounts", "status_code=403, Not enough quota to pre-consume for this request: $0.030000 remaining, $0.080000 required", []string{"Insufficient balance", "$0.030000", "$0.080000"}},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			log := formattedErrorLog(tc.content)
			for _, want := range tc.contains {
				assert.Contains(t, log.Content, want)
			}
			parsed, err := common.StrToMap(log.Other)
			require.NoError(t, err)
			assert.NotContains(t, parsed, "admin_info")
			assert.NotContains(t, log.Content, "http")
			assert.NotContains(t, log.Content, "status_code=403,")
		})
	}
}

func TestFormatUserLogKeepsHidingEverythingElse(t *testing.T) {
	cases := map[string]string{
		"upstream text":            "status_code=500, dial tcp 10.0.0.1:443: connect: connection refused (request id: abc)",
		"upstream host in message": "status_code=502, upstream https://supplier.example/v1 rejected the request",
		"plugin rejection":         "status_code=400, Unsupported video field: input",
		"quota with url amount":    "status_code=403, Not enough quota to pre-consume for this request: https://evil.example/x remaining, ¥0.572000 required",
		"quota with trailing text": "status_code=403, Not enough quota to pre-consume for this request: ¥0.221178 remaining, ¥0.572000 required; see http://supplier.example",
		"subscription error":       "status_code=403, Subscription quota is insufficient or no subscription is configured: upstream said no",
		"empty":                    "",
	}
	for name, content := range cases {
		t.Run(name, func(t *testing.T) {
			log := formattedErrorLog(content)
			assert.Equal(t, "Request failed", log.Content)
			parsed, err := common.StrToMap(log.Other)
			require.NoError(t, err)
			assert.NotContains(t, parsed, "admin_info")
		})
	}
}

func TestAddressLikePattern(t *testing.T) {
	for _, hit := range []string{"https://a.example", "10.0.0.1", "api.supplier.com", "host:443", "evil.top/x"} {
		assert.True(t, addressLikePattern.MatchString(hit), hit)
	}
	for _, miss := range []string{"Insufficient balance: ¥0.221178 remaining, ¥0.572000 needed for this request", "Token quota exhausted: $0.03 remaining, $0.08 needed"} {
		assert.False(t, addressLikePattern.MatchString(miss), miss)
	}
}

// Every locale renders the same placeholders, so the whitelist must recognise
// each shipped template; a new locale without a matching pattern fails here.
func TestUserQuotaTemplatesCoverEveryLocale(t *testing.T) {
	entries, err := os.ReadDir("../i18n/locales")
	require.NoError(t, err)
	linePattern := regexp.MustCompile(`^\s*(quota\.(?:pre_consume|user)_insufficient):\s*"(.*)"\s*$`)
	checked := 0
	for _, entry := range entries {
		if entry.IsDir() || !strings.HasSuffix(entry.Name(), ".yaml") {
			continue
		}
		raw, err := os.ReadFile("../i18n/locales/" + entry.Name())
		require.NoError(t, err)
		for _, line := range strings.Split(string(raw), "\n") {
			m := linePattern.FindStringSubmatch(line)
			if m == nil {
				continue
			}
			rendered := strings.NewReplacer("{{.Remaining}}", "¥0.221178", "{{.Required}}", "¥0.572000").Replace(m[2])
			summary := userSafeErrorSummary("status_code=403, " + rendered)
			require.NotNil(t, summary, entry.Name()+" "+m[1])
			assert.Contains(t, summary.Error(), "¥0.221178")
			checked++
		}
	}
	assert.GreaterOrEqual(t, checked, 6)
}
