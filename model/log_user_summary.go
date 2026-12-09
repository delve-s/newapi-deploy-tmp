package model

import (
	"regexp"
	"strings"

	"github.com/QuantumNous/new-api/common"
)

// Error logs shown to ordinary users are rebuilt from safe fields only, because
// upstream text, plugin records and structured content may all carry supplier
// diagnostics. The one exception is a handful of gateway-owned quota messages:
// they tell the user why their own request was refused and contain nothing but
// the amounts the gateway itself formatted. The whitelist below recognises the
// rendered i18n templates (every locale ships the same placeholders), the
// captured values must look like formatted quota, and the rebuilt text is
// checked again for anything address-like before it is exposed.

var userQuotaAmountPattern = regexp.MustCompile(`^[¥$€£]\s?\d[\d,]*(?:\.\d+)?`)

// Rendered forms of i18n.MsgQuotaPreConsumeInsufficient and i18n.MsgQuotaUserInsufficient.
// TestUserQuotaTemplatesCoverEveryLocale keeps this list in step with i18n/locales.
var userQuotaMessageTemplates = []struct {
	key          string
	remainingIdx []int
	pattern      *regexp.Regexp
}{
	{"pre-consume", []int{1, 2}, regexp.MustCompile(`Not enough quota to pre-consume for this request:\s*(\S+)\s+remaining,\s*(\S+)\s+required\s*$`)},
	{"pre-consume", []int{1, 2}, regexp.MustCompile(`预扣费额度失败,\s*用户剩余额度:\s*([^,，]+?),\s*需要预扣费额度:\s*([^,，]+?)\s*$`)},
	{"pre-consume", []int{1, 2}, regexp.MustCompile(`預扣費額度失敗，使用者剩餘額度：([^，]+?)，需要預扣費額度：([^，]+?)\s*$`)},
	{"user", []int{1}, regexp.MustCompile(`Insufficient user quota, remaining quota:\s*(\S+)\s*$`)},
	{"user", []int{1}, regexp.MustCompile(`用户额度不足,\s*剩余额度:\s*([^,，]+?)\s*$`)},
	{"user", []int{1}, regexp.MustCompile(`使用者額度不足，剩餘額度：([^，]+?)\s*$`)},
	// service/quota.go formats the token-cap refusal without i18n.
	{"token", []int{1, 2}, regexp.MustCompile(`token quota is not enough, token remain quota:\s*([^,]+?),\s*need quota:\s*([^,]+?)\s*$`)},
}

var addressLikePattern = regexp.MustCompile(`(?i)(https?://|\b(?:\d{1,3}\.){3}\d{1,3}\b|\b[a-z0-9-]+(?:\.[a-z0-9-]+)*\.(?:com|cn|net|org|io|ai|top|xyz|me|cc|tv|co|dev|app|cloud|site|info|vip|shop|store|online|tech)\b|\b[a-z0-9-]+:\d{2,5}\b)`)

func safeQuotaAmount(value string) bool {
	return userQuotaAmountPattern.MatchString(strings.TrimSpace(value))
}

// userSafeErrorSummary returns the message a user may see for an error log, or
// nil when the stored content is not a recognised gateway quota refusal.
func userSafeErrorSummary(content string) *common.Message {
	for _, template := range userQuotaMessageTemplates {
		match := template.pattern.FindStringSubmatch(content)
		if match == nil {
			continue
		}
		amounts := make([]string, 0, len(template.remainingIdx))
		for _, idx := range template.remainingIdx {
			if idx >= len(match) || !safeQuotaAmount(match[idx]) {
				continue
			}
			amounts = append(amounts, strings.TrimSpace(match[idx]))
		}
		if len(amounts) != len(template.remainingIdx) {
			continue
		}
		var message *common.Message
		switch {
		case template.key == "pre-consume":
			message = common.NewMessage("Insufficient balance: {{remaining}} remaining, {{required}} needed for this request", map[string]any{"remaining": amounts[0], "required": amounts[1]})
		case template.key == "user":
			message = common.NewMessage("Insufficient balance: {{remaining}} remaining", map[string]any{"remaining": amounts[0]})
		default:
			message = common.NewMessage("Token quota exhausted: {{remaining}} remaining, {{required}} needed", map[string]any{"remaining": amounts[0], "required": amounts[1]})
		}
		if addressLikePattern.MatchString(message.Error()) {
			return nil
		}
		return message
	}
	return nil
}
