package service

import (
	"errors"
	"regexp"
	"strings"
)

var (
	// Addresses identify suppliers or internal egress hosts even without a
	// scheme, so approved public text must not contain any of these shapes.
	taskPublicErrorAddressPattern = regexp.MustCompile(`(?i)(https?://|www\.|\b(?:\d{1,3}\.){3}\d{1,3}\b|\b[a-z0-9-]+(?:\.[a-z0-9-]+)*\.(?:com|cn|net|org|io|ai|top|xyz|me|cc|tv|co|dev|app|cloud|site|info|vip|shop|store|online|tech|run|pro|fun|live|life|link|icu|one|team|plus|world|space|website|press|pub)\b|\b[a-z][a-z0-9-]*:\d{2,5}\b)`)
	// Credential-shaped words never help a task owner and must be rewritten.
	taskPublicErrorCredentialPattern = regexp.MustCompile(`(?i)(sk-[a-z0-9_-]{6,}|bearer\s+[a-z0-9._-]{6,}|api[_-]?key|secret[_-]?key|access[_-]?token|authorization)`)
)

// ValidateTaskPublicErrorText keeps administrator-approved failure text free
// of addresses and credentials before it can appear in a public projection.
func ValidateTaskPublicErrorText(text string) error {
	trimmed := strings.TrimSpace(text)
	if trimmed == "" {
		return errors.New("message is required")
	}
	if taskPublicErrorAddressPattern.MatchString(trimmed) {
		return errors.New("message must not contain addresses")
	}
	if taskPublicErrorCredentialPattern.MatchString(trimmed) {
		return errors.New("message must not contain credentials")
	}
	return nil
}
