package system_setting

import (
	"strings"
	"unicode/utf8"

	"github.com/QuantumNous/new-api/common"
)

const SiteNoticeBannerOptionKey = "SiteNoticeBanner"

type SiteNoticeBanner struct {
	Text        string `json:"text"`
	ShowDetails bool   `json:"show_details"`
	ButtonText  string `json:"button_text"`
	DialogTitle string `json:"dialog_title"`
	DialogBody  string `json:"dialog_body"`
}

func ParseSiteNoticeBanner(value string) (*SiteNoticeBanner, error) {
	if value == "" {
		return nil, nil
	}

	banner := &SiteNoticeBanner{ShowDetails: true}
	if len(value) > 128*1024 || common.UnmarshalJsonStr(value, &banner) != nil || banner == nil {
		return nil, common.NewMessage("Invalid parameters")
	}

	banner.Text = strings.TrimSpace(banner.Text)
	banner.ButtonText = strings.TrimSpace(banner.ButtonText)
	banner.DialogTitle = strings.TrimSpace(banner.DialogTitle)
	banner.DialogBody = strings.TrimSpace(banner.DialogBody)
	if utf8.RuneCountInString(banner.Text) > 160 ||
		utf8.RuneCountInString(banner.ButtonText) > 24 ||
		utf8.RuneCountInString(banner.DialogTitle) > 90 ||
		utf8.RuneCountInString(banner.DialogBody) > 8000 {
		return nil, common.NewMessage("Invalid parameters")
	}
	return banner, nil
}
