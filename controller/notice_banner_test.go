package controller

import (
	"net/http"
	"net/http/httptest"
	"testing"

	"github.com/QuantumNous/new-api/common"
	"github.com/QuantumNous/new-api/setting/system_setting"
	"github.com/gin-gonic/gin"
	"github.com/stretchr/testify/require"
)

func TestNoticeBannerRevalidationAndLegacyContent(t *testing.T) {
	const key = system_setting.SiteNoticeBannerOptionKey
	common.OptionMapRWMutex.Lock()
	originalOptions := common.OptionMap
	common.OptionMap = map[string]string{"Notice": "Legacy announcement"}
	common.OptionMapRWMutex.Unlock()
	t.Cleanup(func() {
		common.OptionMapRWMutex.Lock()
		common.OptionMap = originalOptions
		common.OptionMapRWMutex.Unlock()
	})

	router := gin.New()
	router.GET("/api/notice", GetNotice)
	get := func(etag string) *httptest.ResponseRecorder {
		response := httptest.NewRecorder()
		request := httptest.NewRequest(http.MethodGet, "/api/notice", nil)
		request.Header.Set("If-None-Match", etag)
		router.ServeHTTP(response, request)
		return response
	}

	legacy := get("")
	require.Equal(t, http.StatusOK, legacy.Code)
	require.JSONEq(t, `{"success":true,"message":"","data":"Legacy announcement"}`, legacy.Body.String())
	require.Equal(t, http.StatusNotModified, get(legacy.Header().Get("ETag")).Code)

	common.OptionMapRWMutex.Lock()
	common.OptionMap[key] = `{"text":"  Banner text  ","show_details":false,"dialog_body":"**Full text**"}`
	common.OptionMapRWMutex.Unlock()
	configured := get(legacy.Header().Get("ETag"))
	require.Equal(t, http.StatusOK, configured.Code)
	require.Equal(t, "no-cache", configured.Header().Get("Cache-Control"))
	require.JSONEq(t, `{"success":true,"message":"","data":"Legacy announcement","banner":{"text":"Banner text","show_details":false,"button_text":"","dialog_title":"","dialog_body":"**Full text**"}}`, configured.Body.String())
	require.Equal(t, http.StatusNotModified, get(configured.Header().Get("ETag")).Code)
}
