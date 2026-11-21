package controller

import (
	"crypto/rand"
	"crypto/rsa"
	"crypto/sha256"
	"crypto/x509"
	"encoding/base64"
	"encoding/pem"
	"fmt"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/QuantumNous/new-api/common"
	"github.com/QuantumNous/new-api/middleware"
	"github.com/QuantumNous/new-api/model"
	"github.com/QuantumNous/new-api/service"
	"github.com/gin-gonic/gin"
	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

func issueTemporaryLoginForTest(t *testing.T, identity service.AuthIdentity, target *model.User) service.TemporaryLoginGrant {
	t.Helper()
	operation := service.VerificationOperation{Scope: service.VerificationScopeTemporaryLoginCreate, Context: []byte(fmt.Sprintf(`{"user_id":%d}`, target.Id))}
	proof := issueSecurityEnrollmentProof(t, identity, operation, service.VerificationMethodPassword)
	response := adminUserRequest(http.MethodPost, "/api/user/:id/temporary-login", "", proof, identity, common.RoleRootUser, gin.Params{{Key: "id", Value: fmt.Sprint(target.Id)}}, AdminCreateTemporaryLogin)
	require.Equal(t, http.StatusOK, response.Code, response.Body.String())
	var result struct {
		Success bool                        `json:"success"`
		Data    service.TemporaryLoginGrant `json:"data"`
	}
	require.NoError(t, common.Unmarshal(response.Body.Bytes(), &result))
	require.True(t, result.Success, response.Body.String())
	require.NotEmpty(t, result.Data.Password)
	return result.Data
}

func exchangeTemporaryLoginForTest(t *testing.T, username, password string) *httptest.ResponseRecorder {
	t.Helper()
	previous := common.PasswordLoginEnabled
	common.PasswordLoginEnabled = true
	defer func() { common.PasswordLoginEnabled = previous }()
	response := httptest.NewRecorder()
	body, err := common.Marshal(map[string]string{"username": username, "password": password})
	require.NoError(t, err)
	request := httptest.NewRequest(http.MethodPost, "/api/user/login", strings.NewReader(string(body)))
	request.Header.Set("Content-Type", "application/json")
	engine := gin.New()
	engine.POST("/api/user/login", Login)
	engine.ServeHTTP(response, request)
	return response
}

func requireTemporaryLoginDenied(t *testing.T, response *httptest.ResponseRecorder) {
	t.Helper()
	require.Equal(t, http.StatusOK, response.Code, response.Body.String())
	require.Contains(t, response.Body.String(), `"success":false`)
	require.NotContains(t, response.Body.String(), "temporary")
	require.Empty(t, response.Result().Cookies())
}

func TestTemporaryLoginPreservesAccountAndIssuesFullTargetSession(t *testing.T) {
	_, actor, target := setupAdminUserTest(t)
	existing, err := service.CreateLoginSession(target.Id, "password", "127.0.0.1", "existing-user")
	require.NoError(t, err)
	originalIdentity, err := service.ParseAccessToken(existing.AccessToken)
	require.NoError(t, err)
	grant := issueTemporaryLoginForTest(t, actor, target)
	require.InDelta(t, time.Now().Add(5*time.Minute).Unix(), grant.ExpiresAt, 3)
	var flow model.AuthFlow
	require.NoError(t, model.DB.First(&flow, grant.ID).Error)
	require.NotContains(t, flow.TokenHash, grant.Password)
	require.NotContains(t, flow.Payload, grant.Password)
	// Delegation does not disable target MFA; the grant carries administrator authorization.
	require.NoError(t, model.DB.Create(&model.TwoFA{UserId: target.Id, Secret: "JBSWY3DPEHPK3PXP", IsEnabled: true}).Error)
	response := exchangeTemporaryLoginForTest(t, target.Username, grant.Password)
	require.Equal(t, http.StatusOK, response.Code, response.Body.String())
	var result struct {
		Success bool `json:"success"`
		Data    struct {
			service.AuthBundle
			User struct {
				model.User
				HasPassword bool `json:"has_password"`
			} `json:"user"`
		} `json:"data"`
	}
	require.NoError(t, common.Unmarshal(response.Body.Bytes(), &result))
	require.True(t, result.Success, response.Body.String())
	require.Equal(t, target.Id, result.Data.User.Id)
	require.Equal(t, target.Role, result.Data.User.Role)
	require.True(t, result.Data.User.HasPassword, "temporary login must preserve the normal account-security profile")
	require.Equal(t, "temporary_password", result.Data.Session.LoginMethod)
	require.InDelta(t, time.Now().Add(30*time.Minute).Unix(), result.Data.Session.ExpiresAt, 3)
	identity, err := service.ParseAccessToken(result.Data.AccessToken)
	require.NoError(t, err)
	_, user, err := service.ValidateLoginSession(identity)
	require.NoError(t, err)
	require.Equal(t, target.Id, user.Id)
	stored, err := model.GetUserById(target.Id, true)
	require.NoError(t, err)
	require.Equal(t, target.Password, stored.Password)
	require.Equal(t, target.AuthVersion, stored.AuthVersion)
	_, _, err = service.ValidateLoginSession(originalIdentity)
	require.NoError(t, err)
	var refresh string
	for _, cookie := range response.Result().Cookies() {
		if cookie.Name == service.RefreshCookieName {
			refresh = cookie.Value
		}
	}
	require.NotEmpty(t, refresh)
	next, _, err := service.RefreshLoginSession(refresh, identity.SessionID, "127.0.0.1", "test")
	require.NoError(t, err)
	require.Equal(t, result.Data.Session.ExpiresAt, next.Session.ExpiresAt)
	replay := exchangeTemporaryLoginForTest(t, target.Username, grant.Password)
	requireTemporaryLoginDenied(t, replay)
	var auditCount int64
	require.NoError(t, model.LOG_DB.Model(&model.AuditLog{}).Where("action = ?", "user.temporary_login.used").Count(&auditCount).Error)
	require.EqualValues(t, 1, auditCount)
}

func TestTemporaryLoginRejectsInvalidAuthorizationAndChangedAccounts(t *testing.T) {
	for _, scenario := range []string{"expired", "wrong_user", "disabled_target", "promoted_target", "changed_password", "revoked_issuer", "demoted_issuer"} {
		t.Run(scenario, func(t *testing.T) {
			operator, actor, target := setupAdminUserTest(t)
			grant := issueTemporaryLoginForTest(t, actor, target)
			username := target.Username
			switch scenario {
			case "expired":
				require.NoError(t, model.DB.Model(&model.AuthFlow{}).Where("id = ?", grant.ID).Update("expires_at", time.Now().Add(-time.Second)).Error)
			case "wrong_user":
				username = "another-user"
			case "disabled_target":
				require.NoError(t, model.DB.Model(target).Update("status", common.UserStatusDisabled).Error)
			case "promoted_target":
				require.NoError(t, model.DB.Model(target).Update("role", common.RoleAdminUser).Error)
			case "changed_password":
				require.NoError(t, model.DB.Model(target).Update("auth_version", target.AuthVersion+1).Error)
			case "revoked_issuer":
				_, err := model.RevokeUserSession(operator.Id, actor.SessionID, "test")
				require.NoError(t, err)
			case "demoted_issuer":
				require.NoError(t, model.DB.Model(operator).Update("role", common.RoleCommonUser).Error)
			}
			response := exchangeTemporaryLoginForTest(t, username, grant.Password)
			requireTemporaryLoginDenied(t, response)
			require.NotContains(t, response.Body.String(), grant.Password)
			var count int64
			require.NoError(t, model.DB.Model(&model.UserSession{}).Where("user_id = ?", target.Id).Count(&count).Error)
			require.Zero(t, count)
		})
	}
}

func TestTemporaryLoginRequiresRootAndProof(t *testing.T) {
	_, actor, target := setupAdminUserTest(t)
	for _, role := range []int{common.RoleCommonUser, common.RoleAdminUser, common.RoleRootUser} {
		response := adminUserRequest(http.MethodPost, "/api/user/:id/temporary-login", "", "", actor, role, gin.Params{{Key: "id", Value: fmt.Sprint(target.Id)}}, AdminCreateTemporaryLogin)
		require.False(t, strings.Contains(response.Body.String(), `"success":true`), response.Body.String())
	}
	var count int64
	require.NoError(t, model.DB.Model(&model.AuthFlow{}).Where("purpose = ?", model.AuthFlowPurposeTemporaryLogin).Count(&count).Error)
	require.Zero(t, count)
}

func TestTemporaryLoginRetainsDelegationWhenAuditDatabaseIsUnavailable(t *testing.T) {
	for _, used := range []bool{false, true} {
		t.Run(fmt.Sprint(used), func(t *testing.T) {
			_, actor, target := setupAdminUserTest(t)
			model.LOG_DB = nil
			grant := issueTemporaryLoginForTest(t, actor, target)
			var temporaryIdentity service.AuthIdentity
			if used {
				response := exchangeTemporaryLoginForTest(t, target.Username, grant.Password)
				require.Equal(t, http.StatusOK, response.Code, response.Body.String())
				var result struct {
					Data service.AuthBundle `json:"data"`
				}
				require.NoError(t, common.Unmarshal(response.Body.Bytes(), &result))
				var err error
				temporaryIdentity, err = service.ParseAccessToken(result.Data.AccessToken)
				require.NoError(t, err)
			}
			operation := service.VerificationOperation{Scope: service.VerificationScopeTemporaryLoginRevoke, Context: []byte(fmt.Sprintf(`{"user_id":%d,"grant_id":%d}`, target.Id, grant.ID))}
			proof := issueSecurityEnrollmentProof(t, actor, operation, service.VerificationMethodPassword)
			response := adminUserRequest(http.MethodDelete, "/api/user/:id/temporary-login/:grant_id", "", proof, actor, common.RoleRootUser, gin.Params{{Key: "id", Value: fmt.Sprint(target.Id)}, {Key: "grant_id", Value: fmt.Sprint(grant.ID)}}, AdminRevokeTemporaryLogin)
			require.Contains(t, response.Body.String(), `"success":true`)
			if used {
				_, _, err := service.ValidateLoginSession(temporaryIdentity)
				require.Error(t, err)
			}
			_, ordinary, err := model.CreateAuthFlow(model.AuthFlowCreate{Purpose: model.AuthFlowPurposeOAuth, ExpiresAt: time.Now().Add(time.Minute)})
			require.NoError(t, err)
			require.NoError(t, model.DeleteExpiredAuthFlows(time.Now().Add(48*time.Hour)))
			var flow model.AuthFlow
			require.NoError(t, model.DB.First(&flow, grant.ID).Error, "delegation provenance must survive ordinary authentication cleanup")
			require.Equal(t, target.Id, flow.UserId)
			var payload model.TemporaryLoginPayload
			require.NoError(t, common.UnmarshalJsonStr(flow.Payload, &payload))
			require.Equal(t, actor.UserID, payload.Authorization.UserID)
			require.NotZero(t, payload.RevokedAt)
			var fields map[string]any
			require.NoError(t, common.UnmarshalJsonStr(flow.Payload, &fields))
			require.EqualValues(t, actor.UserID, fields["revoked_by"])
			require.Equal(t, used, flow.ConsumedAt != nil)
			require.NotContains(t, flow.Payload, grant.Password)
			var count int64
			require.NoError(t, model.DB.Model(&model.AuthFlow{}).Where("id = ?", ordinary.Id).Count(&count).Error)
			require.Zero(t, count, "ordinary expired authentication state must still be removed")
			requireTemporaryLoginDenied(t, exchangeTemporaryLoginForTest(t, target.Username, grant.Password))
		})
	}
}

func TestTemporaryLoginRevocationBeforeAndAfterUse(t *testing.T) {
	for _, used := range []bool{false, true} {
		t.Run(fmt.Sprint(used), func(t *testing.T) {
			_, actor, target := setupAdminUserTest(t)
			existing, err := service.CreateLoginSession(target.Id, "password", "127.0.0.1", "existing")
			require.NoError(t, err)
			existingIdentity, err := service.ParseAccessToken(existing.AccessToken)
			require.NoError(t, err)
			grant := issueTemporaryLoginForTest(t, actor, target)
			var temporaryIdentity service.AuthIdentity
			if used {
				bundle, _, _, _, err := service.RedeemTemporaryLogin(target.Username, grant.Password, "127.0.0.1", "test")
				require.NoError(t, err)
				temporaryIdentity, err = service.ParseAccessToken(bundle.AccessToken)
				require.NoError(t, err)
			}
			for range 2 {
				operation := service.VerificationOperation{Scope: service.VerificationScopeTemporaryLoginRevoke, Context: []byte(fmt.Sprintf(`{"user_id":%d,"grant_id":%d}`, target.Id, grant.ID))}
				proof := issueSecurityEnrollmentProof(t, actor, operation, service.VerificationMethodPassword)
				response := adminUserRequest(http.MethodDelete, "/api/user/:id/temporary-login/:grant_id", "", proof, actor, common.RoleRootUser, gin.Params{{Key: "id", Value: fmt.Sprint(target.Id)}, {Key: "grant_id", Value: fmt.Sprint(grant.ID)}}, AdminRevokeTemporaryLogin)
				require.Equal(t, http.StatusOK, response.Code, response.Body.String())
				require.Contains(t, response.Body.String(), `"success":true`)
			}
			requireTemporaryLoginDenied(t, exchangeTemporaryLoginForTest(t, target.Username, grant.Password))
			if used {
				_, _, err := service.ValidateLoginSession(temporaryIdentity)
				require.Error(t, err)
			}
			_, _, err = service.ValidateLoginSession(existingIdentity)
			require.NoError(t, err)
			response := adminUserRequest(http.MethodGet, "/api/user/:id/temporary-login", "", "", actor, common.RoleRootUser, gin.Params{{Key: "id", Value: fmt.Sprint(target.Id)}}, AdminListTemporaryLogins)
			require.Equal(t, http.StatusOK, response.Code)
			require.NotContains(t, response.Body.String(), grant.Password)
			require.NotContains(t, response.Body.String(), "token_hash")
		})
	}
}

func TestTemporaryLoginSessionLimitRollsBackGrantConsumption(t *testing.T) {
	_, actor, target := setupAdminUserTest(t)
	first := issueTemporaryLoginForTest(t, actor, target)
	active, _, _, _, err := service.RedeemTemporaryLogin(target.Username, first.Password, "", "")
	require.NoError(t, err)
	grant := issueTemporaryLoginForTest(t, actor, target)
	_, _, _, _, err = service.RedeemTemporaryLogin(target.Username, grant.Password, "127.0.0.1", "test")
	require.ErrorIs(t, err, model.ErrUserSessionLimit)
	var flow model.AuthFlow
	require.NoError(t, model.DB.First(&flow, grant.ID).Error)
	require.Nil(t, flow.ConsumedAt)
	_, err = model.RevokeUserSession(target.Id, active.Session.SID, "test")
	require.NoError(t, err)
	_, _, _, _, err = service.RedeemTemporaryLogin(target.Username, grant.Password, "127.0.0.1", "test")
	require.NoError(t, err)
}

func TestTemporaryLoginAndPersonalSessionLimitsAreIndependent(t *testing.T) {
	_, actor, target := setupAdminUserTest(t)
	active, issuance := common.UserSessionActiveLimit, common.UserSessionIssuanceLimit
	t.Cleanup(func() { common.UserSessionActiveLimit, common.UserSessionIssuanceLimit = active, issuance })
	common.UserSessionActiveLimit, common.UserSessionIssuanceLimit = 1, 3
	personal, err := service.CreateLoginSession(target.Id, "password", "", "")
	require.NoError(t, err)
	for range 2 {
		grant := issueTemporaryLoginForTest(t, actor, target)
		bundle, _, _, _, err := service.RedeemTemporaryLogin(target.Username, grant.Password, "", "")
		require.NoError(t, err, "a full personal quota must not consume the delegation quota")
		_, err = model.RevokeUserSession(target.Id, bundle.Session.SID, "test")
		require.NoError(t, err)
	}
	grant := issueTemporaryLoginForTest(t, actor, target)
	delegated, _, _, _, err := service.RedeemTemporaryLogin(target.Username, grant.Password, "", "")
	require.NoError(t, err)
	_, err = model.RevokeUserSession(target.Id, personal.Session.SID, "test")
	require.NoError(t, err)
	response := exchangeTemporaryLoginForTest(t, target.Username, "managed-password")
	require.Contains(t, response.Body.String(), `"success":true`, "delegations must not consume the personal issuance or active quota")
	identity, err := service.ParseAccessToken(delegated.AccessToken)
	require.NoError(t, err)
	_, _, err = service.ValidateLoginSession(identity)
	require.NoError(t, err)
}

func TestTemporaryLoginIsolatesPersonalViewsAndAuditsRealKeyAccess(t *testing.T) {
	_, actor, target := setupAdminUserTest(t)
	// Initialize production column quoting while retaining the separate audit store.
	logDB := model.LOG_DB
	t.Setenv("LOG_SQL_DSN", "")
	require.NoError(t, model.InitLogDB())
	model.LOG_DB = logDB
	require.NoError(t, model.DB.AutoMigrate(&model.Token{}))
	token := model.Token{UserId: target.Id, Key: "temporary-login-regression-key", Name: "test-key"}
	require.NoError(t, model.DB.Create(&token).Error)
	personal, err := service.CreateLoginSession(target.Id, "password", "", "")
	require.NoError(t, err)
	grant := issueTemporaryLoginForTest(t, actor, target)
	var login struct {
		Data service.AuthBundle `json:"data"`
	}
	require.NoError(t, common.Unmarshal(exchangeTemporaryLoginForTest(t, target.Username, grant.Password).Body.Bytes(), &login))
	require.NotEmpty(t, login.Data.AccessToken)

	router := gin.New()
	router.GET("/api/audit/self", middleware.UserAuth(), GetAuditLogs)
	router.GET("/api/user/sessions", middleware.UserAuth(), GetLoginSessions)
	router.DELETE("/api/user/sessions/:sid", middleware.UserAuth(), DeleteLoginSession)
	router.POST("/api/user/sessions/revoke-others", middleware.UserAuth(), RevokeOtherLoginSessions)
	router.GET("/api/audit/", middleware.RootAuth(), GetAuditLogs)
	router.POST("/api/token/:id/key", middleware.UserAuth(), middleware.TokenOperationAudit(), GetTokenKey)
	router.POST("/api/token/batch/keys", middleware.UserAuth(), middleware.TokenOperationAudit(), GetTokenKeysBatch)
	request := func(method, path, token string, body ...string) *httptest.ResponseRecorder {
		recorder := httptest.NewRecorder()
		req := httptest.NewRequest(method, path, strings.NewReader(strings.Join(body, "")))
		req.Header.Set("Authorization", "Bearer "+token)
		req.Header.Set("Content-Type", "application/json")
		router.ServeHTTP(recorder, req)
		return recorder
	}
	list := request(http.MethodGet, "/api/user/sessions", personal.AccessToken)
	require.Equal(t, http.StatusOK, list.Code)
	require.Contains(t, list.Body.String(), personal.Session.SID)
	require.NotContains(t, list.Body.String(), login.Data.Session.SID)
	require.NotContains(t, list.Body.String(), model.TemporaryLoginMethod)
	delegatedList := request(http.MethodGet, "/api/user/sessions", login.Data.AccessToken)
	require.Equal(t, http.StatusOK, delegatedList.Code)
	require.Contains(t, delegatedList.Body.String(), personal.Session.SID)
	require.NotContains(t, delegatedList.Body.String(), login.Data.Session.SID)
	other, err := service.CreateLoginSession(target.Id, "password", "", "")
	require.NoError(t, err)
	require.Equal(t, http.StatusOK, request(http.MethodDelete, "/api/user/sessions/"+other.Session.SID, login.Data.AccessToken).Code)
	keyPath := fmt.Sprintf("/api/token/%d/key", token.Id)
	require.Contains(t, request(http.MethodPost, keyPath, login.Data.AccessToken).Body.String(), token.Key)
	require.Contains(t, request(http.MethodPost, "/api/token/999999/key", login.Data.AccessToken).Body.String(), `"success":false`)
	require.Contains(t, request(http.MethodPost, "/api/token/batch/keys", login.Data.AccessToken, fmt.Sprintf(`{"ids":[%d]}`, token.Id)).Body.String(), token.Key)
	require.Contains(t, request(http.MethodPost, keyPath, personal.AccessToken).Body.String(), token.Key)
	history := request(http.MethodGet, "/api/audit/self", personal.AccessToken)
	require.Equal(t, http.StatusOK, history.Code)
	require.NotContains(t, history.Body.String(), "user.temporary_login.account_access")
	require.Contains(t, history.Body.String(), "token.key_view")
	require.NotContains(t, history.Body.String(), "administrator_id")
	require.NotContains(t, history.Body.String(), model.TemporaryLoginMethod)
	require.NotContains(t, history.Body.String(), grant.Password)
	require.NotContains(t, history.Body.String(), login.Data.Session.SID)
	foreign, err := service.CreateLoginSession(actor.UserID, "password", "", "")
	require.NoError(t, err)
	rootHistory := request(http.MethodGet, "/api/audit/?username="+target.Username, foreign.AccessToken)
	require.Equal(t, http.StatusOK, rootHistory.Code)
	require.Contains(t, rootHistory.Body.String(), "user.temporary_login.account_access")
	require.Contains(t, rootHistory.Body.String(), "token.key_view_batch")
	require.Contains(t, rootHistory.Body.String(), `"success":false`)
	require.Contains(t, rootHistory.Body.String(), fmt.Sprintf(`"administrator_id":%d`, actor.UserID))
	require.Contains(t, rootHistory.Body.String(), fmt.Sprintf(`"target_user_id":%d`, target.Id))
	require.Contains(t, rootHistory.Body.String(), fmt.Sprintf(`"grant_id":%d`, grant.ID))
	require.NotContains(t, rootHistory.Body.String(), token.Key)
	require.NotContains(t, rootHistory.Body.String(), grant.Password)
	require.NotContains(t, rootHistory.Body.String(), login.Data.Session.SID)
	foreignHistory := request(http.MethodGet, "/api/audit/self", foreign.AccessToken)
	require.Equal(t, http.StatusOK, foreignHistory.Code)
	require.NotContains(t, foreignHistory.Body.String(), "user.temporary_login.account_access")
	require.NotContains(t, foreignHistory.Body.String(), "token.key_view")
	require.Equal(t, http.StatusOK, request(http.MethodPost, "/api/user/sessions/revoke-others", login.Data.AccessToken).Code)
	require.Equal(t, http.StatusUnauthorized, request(http.MethodGet, "/api/user/sessions", personal.AccessToken).Code)
	require.Equal(t, http.StatusOK, request(http.MethodGet, "/api/user/sessions", login.Data.AccessToken).Code)
}

func TestTemporaryLoginIssuanceLimitIncludesRevokedSessions(t *testing.T) {
	_, actor, target := setupAdminUserTest(t)
	for range 5 {
		grant := issueTemporaryLoginForTest(t, actor, target)
		delegated, _, _, _, err := service.RedeemTemporaryLogin(target.Username, grant.Password, "", "")
		require.NoError(t, err)
		_, err = model.RevokeUserSession(target.Id, delegated.Session.SID, "test")
		require.NoError(t, err)
	}
	grant := issueTemporaryLoginForTest(t, actor, target)
	_, _, _, _, err := service.RedeemTemporaryLogin(target.Username, grant.Password, "", "")
	require.ErrorIs(t, err, model.ErrUserSessionIssuanceLimit)
	_, err = service.CreateLoginSession(target.Id, "password", "", "")
	require.NoError(t, err)
}

func TestTemporaryLoginConcurrentGrantsRespectActiveLimit(t *testing.T) {
	_, actor, target := setupAdminUserTest(t)
	first := issueTemporaryLoginForTest(t, actor, target)
	second := issueTemporaryLoginForTest(t, actor, target)
	start := make(chan struct{})
	results := make(chan error, 2)
	for _, grant := range []service.TemporaryLoginGrant{first, second} {
		go func() {
			<-start
			_, _, _, _, err := service.RedeemTemporaryLogin(target.Username, grant.Password, "", "")
			results <- err
		}()
	}
	close(start)
	a, b := <-results, <-results
	if a != nil {
		a, b = b, a
	}
	require.NoError(t, a)
	require.ErrorIs(t, b, model.ErrUserSessionLimit)
}

func TestTemporaryLoginConcurrentRedemptionHasOneWinner(t *testing.T) {
	_, actor, target := setupAdminUserTest(t)
	grant := issueTemporaryLoginForTest(t, actor, target)
	var wg sync.WaitGroup
	results := make(chan error, 4)
	start := make(chan struct{})
	for range 4 {
		wg.Go(func() {
			<-start
			_, _, _, _, err := service.RedeemTemporaryLogin(target.Username, grant.Password, "127.0.0.1", "test")
			results <- err
		})
	}
	close(start)
	wg.Wait()
	close(results)
	winners := 0
	for err := range results {
		if err == nil {
			winners++
		}
	}
	require.Equal(t, 1, winners)
	var count int64
	require.NoError(t, model.DB.Model(&model.UserSession{}).Where("user_id = ?", target.Id).Count(&count).Error)
	require.EqualValues(t, 1, count)
}

func TestTemporaryLoginProofCannotCrossTargetOrReplay(t *testing.T) {
	_, actor, target := setupAdminUserTest(t)
	operation := service.VerificationOperation{Scope: service.VerificationScopeTemporaryLoginCreate, Context: []byte(fmt.Sprintf(`{"user_id":%d}`, target.Id))}
	proof := issueSecurityEnrollmentProof(t, actor, operation, service.VerificationMethodPassword)
	wrong := adminUserRequest(http.MethodPost, "/api/user/:id/temporary-login", "", proof, actor, common.RoleRootUser, gin.Params{{Key: "id", Value: fmt.Sprint(target.Id + 1)}}, AdminCreateTemporaryLogin)
	require.NotContains(t, wrong.Body.String(), `"success":true`)
	good := adminUserRequest(http.MethodPost, "/api/user/:id/temporary-login", "", proof, actor, common.RoleRootUser, gin.Params{{Key: "id", Value: fmt.Sprint(target.Id)}}, AdminCreateTemporaryLogin)
	require.Contains(t, good.Body.String(), `"success":true`)
	replay := adminUserRequest(http.MethodPost, "/api/user/:id/temporary-login", "", proof, actor, common.RoleRootUser, gin.Params{{Key: "id", Value: fmt.Sprint(target.Id)}}, AdminCreateTemporaryLogin)
	require.NotContains(t, replay.Body.String(), `"success":true`)
}

func TestTemporaryLoginEncryptedTransportAndAbsoluteExpiry(t *testing.T) {
	_, actor, target := setupAdminUserTest(t)
	grant := issueTemporaryLoginForTest(t, actor, target)
	keyID, publicPEM := common.PasswordEncryptionPublicKey()
	if keyID == "" {
		privatePEM, err := common.GeneratePasswordEncryptionPrivateKey()
		require.NoError(t, err)
		require.NoError(t, common.LoadPasswordEncryptionPrivateKey(privatePEM))
		keyID, publicPEM = common.PasswordEncryptionPublicKey()
	}
	block, _ := pem.Decode([]byte(publicPEM))
	require.NotNil(t, block)
	parsed, err := x509.ParsePKIXPublicKey(block.Bytes)
	require.NoError(t, err)
	publicKey, ok := parsed.(*rsa.PublicKey)
	require.True(t, ok)
	ciphertext, err := rsa.EncryptOAEP(sha256.New(), rand.Reader, publicKey, []byte(grant.Password), nil)
	require.NoError(t, err)
	common.PasswordLoginEncryptionEnabled = true
	requireTemporaryLoginDenied(t, exchangeTemporaryLoginForTest(t, target.Username, grant.Password))
	body, err := common.Marshal(LoginRequest{Username: target.Username, PasswordEncrypted: base64.StdEncoding.EncodeToString(ciphertext), EncryptionKeyID: keyID})
	require.NoError(t, err)
	previous := common.PasswordLoginEnabled
	common.PasswordLoginEnabled = true
	defer func() { common.PasswordLoginEnabled = previous }()
	response := securityEnrollmentRequest(http.MethodPost, "/api/user/login", string(body), "", service.AuthIdentity{}, Login)
	require.Equal(t, http.StatusOK, response.Code, response.Body.String())
	var result struct {
		Success bool               `json:"success"`
		Data    service.AuthBundle `json:"data"`
	}
	require.NoError(t, common.Unmarshal(response.Body.Bytes(), &result))
	require.True(t, result.Success)
	identity, err := service.ParseAccessToken(result.Data.AccessToken)
	require.NoError(t, err)
	require.NoError(t, model.DB.Model(&model.UserSession{}).Where("sid = ?", identity.SessionID).Update("expires_at", time.Now().Add(-time.Second).Unix()).Error)
	_, _, err = service.ValidateLoginSession(identity)
	require.Error(t, err)
	var refresh string
	for _, cookie := range response.Result().Cookies() {
		if cookie.Name == service.RefreshCookieName {
			refresh = cookie.Value
		}
	}
	require.NotEmpty(t, refresh)
	_, _, err = service.RefreshLoginSession(refresh, identity.SessionID, "127.0.0.1", "test")
	require.Error(t, err)
}

func TestTemporaryLoginCannotAuthenticateSensitiveOperations(t *testing.T) {
	_, actor, target := setupAdminUserTest(t)
	grant := issueTemporaryLoginForTest(t, actor, target)
	bundle, _, _, _, err := service.RedeemTemporaryLogin(target.Username, grant.Password, "127.0.0.1", "test")
	require.NoError(t, err)
	identity, err := service.ParseAccessToken(bundle.AccessToken)
	require.NoError(t, err)
	_, err = service.VerifySecurityInput(identity, service.VerificationInput{Scope: service.VerificationScopePasswordChange, Method: service.VerificationMethodPassword, Password: grant.Password})
	require.Error(t, err, "temporary credentials are never accepted as an account password or security proof")
}

func TestTemporaryLoginSeparatesPersonalLoginHistory(t *testing.T) {
	_, actor, target := setupAdminUserTest(t)
	const lastLogin = int64(123)
	require.NoError(t, model.DB.Model(target).Update("last_login_at", lastLogin).Error)
	grant := issueTemporaryLoginForTest(t, actor, target)
	response := exchangeTemporaryLoginForTest(t, target.Username, grant.Password)
	require.Contains(t, response.Body.String(), `"success":true`)
	stored, err := model.GetUserById(target.Id, true)
	require.NoError(t, err)
	assert.Equal(t, lastLogin, stored.LastLoginAt, "administrator delegation is not a personal login")
	logs, total, err := model.GetAuditLogs(model.AuditLogFilter{UserId: target.Id, SelfView: true}, 0, 20, target.Role)
	require.NoError(t, err)
	require.Zero(t, total)
	require.Empty(t, logs)
	logs, _, err = model.GetAuditLogs(model.AuditLogFilter{UserId: actor.UserID}, 0, 20, common.RoleRootUser)
	require.NoError(t, err)
	var found bool
	for _, entry := range logs {
		if entry.Action == "user.temporary_login.used" {
			found = true
			assert.Equal(t, common.RoleRootUser, entry.ActorRole)
			require.NotNil(t, entry.Other.Op)
			params, err := common.Marshal(entry.Other.Op.Params)
			require.NoError(t, err)
			assert.JSONEq(t, fmt.Sprintf(`{"user_id":%d,"grant_id":%d}`, target.Id, grant.ID), string(params))
		}
	}
	assert.True(t, found, "the real actor and target must remain auditable")

	response = exchangeTemporaryLoginForTest(t, target.Username, "managed-password")
	require.Contains(t, response.Body.String(), `"success":true`)
	stored, err = model.GetUserById(target.Id, true)
	require.NoError(t, err)
	assert.Greater(t, stored.LastLoginAt, lastLogin)
	logs, total, err = model.GetAuditLogs(model.AuditLogFilter{UserId: target.Id, SelfView: true}, 0, 20, target.Role)
	require.NoError(t, err)
	require.EqualValues(t, 1, total)
	require.Len(t, logs, 1)
	assert.Equal(t, "login", logs[0].Action)
	assert.Equal(t, "password", logs[0].Other.LoginMethod)
}

func TestTemporaryLoginLegacyAuditVisibilityAndPagination(t *testing.T) {
	_, _, target := setupAdminUserTest(t)
	for _, entry := range []model.AuditLog{
		{Category: model.AuditCategoryLogin, Action: "login", Content: "Logged in successfully via password", CreatedAt: 1},
		{Category: model.AuditCategorySecurity, Action: "user.security_verify", Content: "Completed security verification", CreatedAt: 2},
		{Category: model.AuditCategoryLogin, Action: "login", Content: "Logged in successfully via temporary_password", RequestId: "legacy-delegation", CreatedAt: 3, Other: model.AuditOther{LoginMethod: "temporary_password"}},
		{Category: model.AuditCategorySecurity, Action: "token.key_view", AuthMethod: model.TemporaryLoginMethod, RequestId: "marked-delegation", CreatedAt: 4},
	} {
		entry.UserId, entry.ActorRole = target.Id, target.Role
		model.RecordAuditLog(nil, entry)
	}
	for _, viewer := range []struct {
		role int
		self bool
	}{{common.RoleCommonUser, true}, {common.RoleAdminUser, false}, {common.RoleRootUser, true}} {
		filter := model.AuditLogFilter{UserId: target.Id, SelfView: viewer.self}
		logs, total, err := model.GetAuditLogs(filter, 0, 1, viewer.role)
		require.NoError(t, err)
		assert.EqualValues(t, 2, total)
		require.Len(t, logs, 1)
		assert.Equal(t, "user.security_verify", logs[0].Action)
		logs, total, err = model.GetAuditLogs(filter, 1, 1, viewer.role)
		require.NoError(t, err)
		assert.EqualValues(t, 2, total)
		require.Len(t, logs, 1)
		assert.Equal(t, "Logged in successfully via password", logs[0].Content)
		filter.RequestId = "legacy-delegation"
		logs, total, err = model.GetAuditLogs(filter, 0, 10, viewer.role)
		require.NoError(t, err)
		assert.Zero(t, total)
		assert.Empty(t, logs)
	}
	logs, total, err := model.GetAuditLogs(model.AuditLogFilter{UserId: target.Id}, 0, 10, common.RoleRootUser)
	require.NoError(t, err)
	assert.EqualValues(t, 4, total, "historical records remain available to root")
	require.Len(t, logs, 4)
	assert.Equal(t, "marked-delegation", logs[0].RequestId)
	assert.Equal(t, "legacy-delegation", logs[1].RequestId)
}

func TestTemporaryLoginSessionListPreservesPersonalDevices(t *testing.T) {
	_, _, target := setupAdminUserTest(t)
	ordinary, err := service.CreateLoginSession(target.Id, "password", "127.0.0.1", "personal")
	require.NoError(t, err)
	other, err := service.CreateLoginSession(target.Id, "password", "127.0.0.1", "other")
	require.NoError(t, err)
	// Exactly fill the list limit with management sessions newer than personal sessions.
	now := time.Now().Unix()
	rows := make([]model.UserSession, 100)
	for i := range rows {
		rows[i] = model.UserSession{SID: fmt.Sprintf("delegation-%03d", i), UserID: target.Id, Version: 1, UserAuthVersion: target.AuthVersion,
			Status: model.UserSessionStatusActive, RefreshHash: "unused", LoginMethod: "temporary_password",
			CreatedAt: now + 1, LastActiveAt: now + 1, ExpiresAt: now + 1800}
	}
	require.NoError(t, model.DB.Create(&rows).Error)
	for _, current := range []string{ordinary.Session.SID, rows[0].SID, ""} {
		sessions, err := service.ListLoginSessions(target.Id, current)
		require.NoError(t, err)
		require.Len(t, sessions, 2)
		personal := make([]string, 0, 2)
		for _, session := range sessions {
			if session.LoginMethod != model.TemporaryLoginMethod {
				personal = append(personal, session.SID)
			}
		}
		assert.ElementsMatch(t, []string{ordinary.Session.SID, other.Session.SID}, personal)
		if current == ordinary.Session.SID {
			assert.Equal(t, current, sessions[0].SID)
			assert.True(t, sessions[0].Current)
		} else {
			for _, session := range sessions {
				assert.False(t, session.Current)
			}
		}
	}
}

func TestTemporaryLoginPersonalRevokeStillTerminatesDelegation(t *testing.T) {
	_, actor, target := setupAdminUserTest(t)
	current, err := service.CreateLoginSession(target.Id, "password", "127.0.0.1", "personal")
	require.NoError(t, err)
	_, err = service.CreateLoginSession(target.Id, "password", "127.0.0.1", "other-personal")
	require.NoError(t, err)
	grant := issueTemporaryLoginForTest(t, actor, target)
	bundle, _, _, _, err := service.RedeemTemporaryLogin(target.Username, grant.Password, "127.0.0.1", "administrator")
	require.NoError(t, err)
	identity, err := service.ParseAccessToken(bundle.AccessToken)
	require.NoError(t, err)
	count, err := model.RevokeOtherUserSessions(target.Id, current.Session.SID, "user_revoked_others")
	require.NoError(t, err)
	assert.EqualValues(t, 1, count, "bulk sign-out reports personal devices while revoking all other sessions")
	_, _, err = service.ValidateLoginSession(identity)
	assert.Error(t, err, "display isolation must never bypass account security revocation")
	grants, err := service.ListTemporaryLogins(target.Id)
	require.NoError(t, err)
	require.Len(t, grants, 1)
	assert.False(t, grants[0].SessionActive)
}
