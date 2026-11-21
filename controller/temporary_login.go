package controller

import (
	"errors"
	"net/http"
	"strconv"
	"strings"

	"github.com/QuantumNous/new-api/common"
	"github.com/QuantumNous/new-api/logger"
	"github.com/QuantumNous/new-api/middleware"
	"github.com/QuantumNous/new-api/model"
	"github.com/QuantumNous/new-api/service"
	"github.com/gin-gonic/gin"
	"gorm.io/gorm"
)

func temporaryLoginAdminTarget(c *gin.Context) (int, service.AuthIdentity, bool) {
	setAuthNoStore(c)
	identity, ok := middleware.GetStepUpIdentity(c)
	if !ok || c.GetInt("role") != common.RoleRootUser || c.GetBool("use_access_token") {
		writeAccountStatusError(c, http.StatusForbidden, "Unauthorized, insufficient privileges")
		return 0, identity, false
	}
	if _, pat := model.ParseAccessTokenSessionID(identity.SessionID); pat {
		writeAccountStatusError(c, http.StatusForbidden, "Unauthorized, insufficient privileges")
		return 0, identity, false
	}
	targetID, err := strconv.Atoi(c.Param("id"))
	if err != nil || targetID <= 0 {
		writeAccountStatusError(c, http.StatusBadRequest, "Invalid parameters")
		return 0, identity, false
	}
	// Revoke/list must remain available after a target is disabled or promoted.
	return targetID, identity, true
}

func AdminCreateTemporaryLogin(c *gin.Context) {
	targetID, _, ok := temporaryLoginAdminTarget(c)
	if !ok {
		return
	}
	authorization := requireAdminUserProof(c, service.VerificationScopeTemporaryLoginCreate, service.AdminUserContext{UserID: targetID})
	if authorization == nil {
		return
	}
	grant, err := service.CreateTemporaryLogin(authorization, targetID)
	if err != nil {
		writeSecurityOperationError(c, err)
		return
	}
	recordTemporaryLoginAudit(c, authorization.UserID, targetID, grant.ID, "user.temporary_login.created")
	common.ApiSuccess(c, grant)
}

func AdminListTemporaryLogins(c *gin.Context) {
	targetID, identity, ok := temporaryLoginAdminTarget(c)
	if !ok {
		return
	}
	// UserAuth already checks the live session and role; validate again for direct callers.
	_, actor, err := service.ValidateLoginSession(identity)
	if err != nil || actor.Role != common.RoleRootUser {
		writeAccountStatusError(c, http.StatusForbidden, "Unauthorized, insufficient privileges")
		return
	}
	grants, err := service.ListTemporaryLogins(targetID)
	if err != nil {
		writeSecurityOperationError(c, err)
		return
	}
	common.ApiSuccess(c, grants)
}

func AdminRevokeTemporaryLogin(c *gin.Context) {
	targetID, identity, ok := temporaryLoginAdminTarget(c)
	if !ok {
		return
	}
	grantID, err := strconv.ParseInt(c.Param("grant_id"), 10, 64)
	if err != nil || grantID <= 0 {
		writeAccountStatusError(c, http.StatusBadRequest, "Invalid parameters")
		return
	}
	authorization := requireAdminUserProof(c, service.VerificationScopeTemporaryLoginRevoke, service.TemporaryLoginRevokeContext{UserID: targetID, GrantID: grantID})
	if authorization == nil {
		return
	}
	if err := model.RevokeTemporaryLoginGrant(identity, targetID, grantID); err != nil {
		writeSecurityOperationError(c, err)
		return
	}
	recordTemporaryLoginAudit(c, identity.UserID, targetID, grantID, "user.temporary_login.revoked")
	common.ApiSuccess(c, nil)
}

// loginWithTemporaryPassword runs only after the ordinary credential check fails.
// On failure the caller emits the same response as any incorrect password.
func loginWithTemporaryPassword(c *gin.Context, username, password string) bool {
	if len(password) != 43 || strings.TrimSpace(username) == "" || len(username) > 254 {
		return false
	}
	// Keep the delegation origin policy without changing ordinary password clients.
	middleware.SessionCookieOriginGuard()(c)
	if c.IsAborted() {
		return true
	}
	bundle, user, payload, grantID, err := service.RedeemTemporaryLogin(username, password, c.ClientIP(), c.Request.UserAgent())
	if err != nil {
		// No credential, database detail, account status or issuer detail in public errors.
		if !errors.Is(err, model.ErrAuthFlowInvalid) && !errors.Is(err, model.ErrAuthFlowExpired) && !errors.Is(err, model.ErrAuthFlowConsumed) && !errors.Is(err, model.ErrUserSessionInactive) && !errors.Is(err, gorm.ErrRecordNotFound) {
			logger.LogError(c, common.LogText("temporary login failed: %v", err))
		}
		return false
	}
	setAuthNoStore(c)
	recordTemporaryLoginAudit(c, payload.Authorization.UserID, user.Id, grantID, "user.temporary_login.used")
	model.RecordAuditLog(c, model.AuditLog{
		UserId: user.Id, ActorRole: common.RoleRootUser, Category: model.AuditCategorySecurity,
		Action: "user.temporary_login.account_access", AuthMethod: model.TemporaryLoginMethod, Success: true,
		Content: "An administrator accessed your account",
		Other: model.AuditOther{Delegation: &model.AuditDelegation{
			GrantID: grantID, AdministratorID: payload.Authorization.UserID, TargetUserID: user.Id,
		}},
	})
	writeLoginResponse(c, user, bundle)
	return true
}

func recordTemporaryLoginAudit(c *gin.Context, actorID, targetID int, grantID int64, action string) {
	markAuditLogged(c)
	model.RecordAuditLog(c, model.AuditLog{
		UserId: actorID, ActorRole: common.RoleRootUser, Category: model.AuditCategorySecurity,
		Action: action, AuthMethod: "session", Success: true, Content: action,
		Other: model.AuditOther{Op: &model.AuditOperation{Action: action, Params: model.AuditFields{"user_id": targetID, "grant_id": grantID}}},
	})
}
