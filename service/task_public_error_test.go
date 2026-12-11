package service

import "testing"

func TestValidateTaskPublicErrorText(t *testing.T) {
	for _, tc := range []struct {
		name string
		text string
		want error
	}{
		{"plain user guidance", "第1张参考图不符合当前模型规范，请更换后重试。", nil},
		{"mapped provider reason", "参考素材链接已失效，请重新上传后重试", nil},
		{"masked domain remains acceptable", "reference 1 source URL is invalid: DNS resolution failed for ***.***.com", nil},
		{"scheme URL", "see https://example.com/video for details", serviceAddressError()},
		{"bare domain", "the request failed at xingapi.top", serviceAddressError()},
		{"run domain", "the request failed at hi.hi.run", serviceAddressError()},
		{"IPv4", "connect to 127.0.0.1 failed", serviceAddressError()},
		{"internal host with port", "connect to n16-safe-upstream:8080 failed", serviceAddressError()},
		{"credential", "invalid sk-abcdef123456 token", serviceCredentialError()},
		{"bearer token", "invalid Bearer abcdef123456 token", serviceCredentialError()},
		{"empty", "   ", serviceRequiredError()},
	} {
		t.Run(tc.name, func(t *testing.T) {
			err := ValidateTaskPublicErrorText(tc.text)
			if tc.want == nil {
				if err != nil {
					t.Fatalf("expected acceptance, got %v", err)
				}
				return
			}
			if err == nil || err.Error() != tc.want.Error() {
				t.Fatalf("expected %v, got %v", tc.want, err)
			}
		})
	}
}

func serviceAddressError() error    { return &fakeError{"message must not contain addresses"} }
func serviceCredentialError() error { return &fakeError{"message must not contain credentials"} }
func serviceRequiredError() error   { return &fakeError{"message is required"} }

type fakeError struct{ message string }

func (e *fakeError) Error() string { return e.message }
