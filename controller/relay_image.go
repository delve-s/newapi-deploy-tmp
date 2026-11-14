package controller

import (
	"net/http"

	"github.com/QuantumNous/new-api/model"
	relaychannel "github.com/QuantumNous/new-api/relay/channel"
	"github.com/QuantumNous/new-api/service"
	"github.com/gin-gonic/gin"
)

// RelayImageContent accepts only an authenticated encrypted capability issued
// from a generation response. It cannot be used as an arbitrary URL proxy.
func RelayImageContent(c *gin.Context) {
	access, err := service.OpenRelayImageAccess(c.Param("access"))
	if err != nil {
		videoProxyError(c, http.StatusForbidden, "image_access_invalid", "Image access is invalid or expired")
		return
	}
	task := &model.Task{ChannelId: access.ChannelID}
	if err := proxyTaskMedia(c, task, &relaychannel.TaskContentRequest{URL: access.URL, Method: c.Request.Method, Credentialless: true}); err != nil {
		writeTaskMediaProxyError(c, err)
	}
}
