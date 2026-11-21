package controller

import (
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/QuantumNous/new-api/common"
	"github.com/QuantumNous/new-api/model"
	"github.com/QuantumNous/new-api/service"
	"github.com/gin-gonic/gin"
	"github.com/stretchr/testify/require"
)

func TestTemporaryLoginUsesExistingPasswordEndpoint(t *testing.T) {
	_, actor, target := setupAdminUserTest(t)
	previous := common.PasswordLoginEnabled
	common.PasswordLoginEnabled = true
	t.Cleanup(func() { common.PasswordLoginEnabled = previous })
	grant := issueTemporaryLoginForTest(t, actor, target)
	body, err := common.Marshal(LoginRequest{Username: target.Username, Password: grant.Password})
	require.NoError(t, err)
	response := securityEnrollmentRequest(http.MethodPost, "/api/user/login", string(body), "", service.AuthIdentity{}, Login)
	var result struct {
		Success bool `json:"success"`
		Data    struct {
			service.AuthBundle
			User struct {
				Id int `json:"id"`
			} `json:"user"`
		} `json:"data"`
	}
	require.NoError(t, common.Unmarshal(response.Body.Bytes(), &result))
	require.True(t, result.Success, response.Body.String())
	require.Equal(t, service.TemporaryLoginMethod, result.Data.Session.LoginMethod)
	require.Equal(t, target.Id, result.Data.User.Id)
}

func TestTemporaryLoginInvalidPasswordUsesNormalLoginError(t *testing.T) {
	_, actor, target := setupAdminUserTest(t)
	previous := common.PasswordLoginEnabled
	common.PasswordLoginEnabled = true
	t.Cleanup(func() { common.PasswordLoginEnabled = previous })
	grant := issueTemporaryLoginForTest(t, actor, target)
	for _, password := range []string{"wrong-password", strings.Repeat("x", 43)} {
		body, err := common.Marshal(LoginRequest{Username: target.Username, Password: password})
		require.NoError(t, err)
		response := securityEnrollmentRequest(http.MethodPost, "/api/user/login", string(body), "", service.AuthIdentity{}, Login)
		require.Equal(t, http.StatusOK, response.Code)
		require.Contains(t, response.Body.String(), `"success":false`)
		require.NotContains(t, response.Body.String(), "temporary")
		require.NotContains(t, response.Body.String(), grant.Password)
	}
}

func TestTemporaryLoginOriginalPasswordKeepsVerificationPolicy(t *testing.T) {
	for _, withMFA := range []bool{false, true} {
		t.Run(map[bool]string{false: "password", true: "mfa"}[withMFA], func(t *testing.T) {
			_, actor, target := setupAdminUserTest(t)
			previous := common.PasswordLoginEnabled
			common.PasswordLoginEnabled = true
			t.Cleanup(func() { common.PasswordLoginEnabled = previous })
			grant := issueTemporaryLoginForTest(t, actor, target)
			// An ordinary password can have exactly the same length as a grant.
			password := strings.Repeat("p", 43)
			hash, err := common.Password2Hash(password)
			require.NoError(t, err)
			require.NoError(t, model.DB.Model(target).Update("password", hash).Error)
			if withMFA {
				require.NoError(t, model.DB.Create(&model.TwoFA{UserId: target.Id, Secret: "JBSWY3DPEHPK3PXP", IsEnabled: true}).Error)
			}
			response := exchangeTemporaryLoginForTest(t, target.Username, password)
			var result struct {
				Success bool `json:"success"`
				Data    struct {
					RequireVerification bool   `json:"require_verification"`
					AccessToken         string `json:"access_token"`
				} `json:"data"`
			}
			require.NoError(t, common.Unmarshal(response.Body.Bytes(), &result))
			require.True(t, result.Success, response.Body.String())
			require.Equal(t, withMFA, result.Data.RequireVerification)
			if withMFA {
				require.Empty(t, result.Data.AccessToken)
			} else {
				require.NotEmpty(t, result.Data.AccessToken)
			}
			var flow model.AuthFlow
			require.NoError(t, model.DB.First(&flow, grant.ID).Error)
			require.Nil(t, flow.ConsumedAt)
		})
	}
}

func TestTemporaryLoginRespectsDisabledPasswordLogin(t *testing.T) {
	_, actor, target := setupAdminUserTest(t)
	grant := issueTemporaryLoginForTest(t, actor, target)
	previous := common.PasswordLoginEnabled
	common.PasswordLoginEnabled = false
	t.Cleanup(func() { common.PasswordLoginEnabled = previous })
	body, err := common.Marshal(LoginRequest{Username: target.Username, Password: grant.Password})
	require.NoError(t, err)
	response := securityEnrollmentRequest(http.MethodPost, "/api/user/login", string(body), "", service.AuthIdentity{}, Login)
	requireTemporaryLoginDenied(t, response)
	var flow model.AuthFlow
	require.NoError(t, model.DB.First(&flow, grant.ID).Error)
	require.Nil(t, flow.ConsumedAt)
}

func TestTemporaryLoginPasswordEndpointRetainsOriginGuard(t *testing.T) {
	_, actor, target := setupAdminUserTest(t)
	grant := issueTemporaryLoginForTest(t, actor, target)
	previousEnabled, previousSecure := common.PasswordLoginEnabled, common.SessionCookieSecure
	common.PasswordLoginEnabled, common.SessionCookieSecure = true, true
	t.Cleanup(func() { common.PasswordLoginEnabled, common.SessionCookieSecure = previousEnabled, previousSecure })
	body, err := common.Marshal(LoginRequest{Username: target.Username, Password: grant.Password})
	require.NoError(t, err)
	response := httptest.NewRecorder()
	c, _ := gin.CreateTestContext(response)
	c.Request = httptest.NewRequest(http.MethodPost, "https://example.com/api/user/login", strings.NewReader(string(body)))
	c.Request.Header.Set("Origin", "https://untrusted.invalid")
	Login(c)
	require.Equal(t, http.StatusForbidden, response.Code)
	var flow model.AuthFlow
	require.NoError(t, model.DB.First(&flow, grant.ID).Error)
	require.Nil(t, flow.ConsumedAt)
	response = httptest.NewRecorder()
	c, _ = gin.CreateTestContext(response)
	c.Request = httptest.NewRequest(http.MethodPost, "https://example.com/api/user/login", strings.NewReader(string(body)))
	c.Request.Header.Set("Origin", "https://example.com")
	Login(c)
	require.Equal(t, http.StatusOK, response.Code)
	require.Contains(t, response.Body.String(), `"success":true`)
}
