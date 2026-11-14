package service

import (
	"crypto/aes"
	"crypto/cipher"
	"crypto/rand"
	"crypto/sha256"
	"encoding/base64"
	"errors"
	"net/url"
	"strings"
	"time"

	"github.com/QuantumNous/new-api/common"
	"github.com/QuantumNous/new-api/setting/system_setting"
)

const relayImagePath = "/v1/images/content/"

// RelayImageAccess is an authenticated, encrypted capability. No credentials
// are embedded. Downloads use the channel's current proxy and SSRF policy.
type RelayImageAccess struct {
	URL       string `json:"url"`
	ChannelID int    `json:"channel"`
	Expires   int64  `json:"expires"`
}

var ErrRelayImageAccess = errors.New("image access is invalid or expired")

func relayImageCipher() (cipher.AEAD, error) {
	if common.CryptoSecret == "" {
		return nil, ErrRelayImageAccess
	}
	key := sha256.Sum256([]byte("relay-image-access-v1\x00" + common.CryptoSecret))
	block, err := aes.NewCipher(key[:])
	if err != nil {
		return nil, err
	}
	return cipher.NewGCM(block)
}

func BuildRelayImageURL(rawURL string, channelID int) (string, error) {
	base := strings.TrimSpace(system_setting.TaskPublicAddress)
	if base == "" {
		base = strings.TrimSpace(system_setting.ServerAddress)
	}
	if err := ValidateTaskArtifactBaseURL(base); err != nil {
		return "", err
	}
	// Reprojection at a shared writer must not nest an existing capability.
	if strings.HasPrefix(rawURL, strings.TrimRight(base, "/")+relayImagePath) {
		if _, err := OpenRelayImageAccess(strings.TrimPrefix(rawURL, strings.TrimRight(base, "/")+relayImagePath)); err == nil {
			return rawURL, nil
		}
	}
	u, err := url.Parse(rawURL)
	if err != nil || (u.Scheme != "http" && u.Scheme != "https") || u.Host == "" || u.User != nil || u.Fragment != "" || len(rawURL) > 16<<10 || channelID <= 0 {
		return "", ErrRelayImageAccess
	}
	access := RelayImageAccess{URL: rawURL, ChannelID: channelID, Expires: time.Now().Add(24 * time.Hour).Unix()}
	data, err := common.Marshal(access)
	if err != nil {
		return "", err
	}
	aead, err := relayImageCipher()
	if err != nil {
		return "", err
	}
	nonce := make([]byte, aead.NonceSize())
	if _, err := rand.Read(nonce); err != nil {
		return "", err
	}
	sealed := aead.Seal(nonce, nonce, data, []byte(relayImagePath))
	return strings.TrimRight(base, "/") + relayImagePath + base64.RawURLEncoding.EncodeToString(sealed), nil
}

func OpenRelayImageAccess(token string) (*RelayImageAccess, error) {
	if len(token) > 32<<10 {
		return nil, ErrRelayImageAccess
	}
	aead, err := relayImageCipher()
	if err != nil {
		return nil, ErrRelayImageAccess
	}
	sealed, err := base64.RawURLEncoding.Strict().DecodeString(token)
	if err != nil || len(sealed) < aead.NonceSize()+aead.Overhead() {
		return nil, ErrRelayImageAccess
	}
	data, err := aead.Open(nil, sealed[:aead.NonceSize()], sealed[aead.NonceSize():], []byte(relayImagePath))
	if err != nil {
		return nil, ErrRelayImageAccess
	}
	var access RelayImageAccess
	if common.Unmarshal(data, &access) != nil || access.ChannelID <= 0 || access.URL == "" || access.Expires <= time.Now().Unix() {
		return nil, ErrRelayImageAccess
	}
	return &access, nil
}
