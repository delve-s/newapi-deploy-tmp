package service

import (
	"errors"
	"strings"
	"time"

	"github.com/QuantumNous/new-api/common"
	"github.com/QuantumNous/new-api/model"
	"gorm.io/gorm"
)

const TemporaryLoginCredentialTTL = 5 * time.Minute
const TemporaryLoginSessionTTL = 30 * time.Minute
const TemporaryLoginMethod = model.TemporaryLoginMethod

type TemporaryLoginGrant struct {
	ID               int64  `json:"id"`
	Password         string `json:"password,omitempty"`
	ExpiresAt        int64  `json:"expires_at"`
	CreatedAt        int64  `json:"created_at"`
	CreatedBy        int    `json:"created_by"`
	UsedAt           int64  `json:"used_at,omitempty"`
	RevokedAt        int64  `json:"revoked_at,omitempty"`
	SessionExpiresAt int64  `json:"session_expires_at,omitempty"`
	SessionActive    bool   `json:"session_active"`
}

func CreateTemporaryLogin(authorization *model.AuthFlowAuthorization, targetID int) (*TemporaryLoginGrant, error) {
	if authorization == nil {
		return nil, ErrVerificationForbidden
	}
	context, err := common.Marshal(AdminUserContext{UserID: targetID})
	if err != nil {
		return nil, err
	}
	if err := ValidateFlowAuthorization(authorization.AuthSessionIdentity, VerificationOperation{Scope: VerificationScopeTemporaryLoginCreate, Context: context}, authorization); err != nil {
		return nil, err
	}
	token, flow, err := model.CreateTemporaryLoginGrant(authorization, targetID, TemporaryLoginCredentialTTL)
	if err != nil {
		return nil, err
	}
	return &TemporaryLoginGrant{ID: flow.Id, Password: token, ExpiresAt: flow.ExpiresAt.Unix(), CreatedAt: flow.CreatedAt.Unix(), CreatedBy: authorization.UserID}, nil
}

func ListTemporaryLogins(targetID int) ([]TemporaryLoginGrant, error) {
	flows, err := model.ListTemporaryLoginGrants(targetID)
	if err != nil {
		return nil, err
	}
	grants := make([]TemporaryLoginGrant, 0, len(flows))
	for _, flow := range flows {
		var payload model.TemporaryLoginPayload
		if err := common.UnmarshalJsonStr(flow.Payload, &payload); err != nil {
			return nil, err
		}
		grant := TemporaryLoginGrant{ID: flow.Id, ExpiresAt: flow.ExpiresAt.Unix(), CreatedAt: flow.CreatedAt.Unix(), CreatedBy: payload.Authorization.UserID, RevokedAt: payload.RevokedAt}
		if flow.ConsumedAt != nil {
			grant.UsedAt = flow.ConsumedAt.Unix()
			session, err := model.GetUserSessionCached(payload.SessionID)
			if err == nil {
				grant.SessionExpiresAt = session.ExpiresAt
				grant.SessionActive = session.Status == model.UserSessionStatusActive && session.RevokedAt == 0 && session.ExpiresAt > time.Now().Unix()
			} else if !errors.Is(err, model.ErrUserSessionInactive) && !errors.Is(err, gorm.ErrRecordNotFound) {
				return nil, err
			}
		}
		grants = append(grants, grant)
	}
	return grants, nil
}

// RedeemTemporaryLogin is an explicit administrator-delegation ceremony. It
// neither authenticates the target's password nor changes their MFA policy.
func RedeemTemporaryLogin(username, token, ip, userAgent string) (*AuthBundle, *model.User, *model.TemporaryLoginPayload, int64, error) {
	flow, err := model.GetAuthFlow(token, model.AuthFlowMatch{Purpose: model.AuthFlowPurposeTemporaryLogin})
	if err != nil {
		return nil, nil, nil, 0, err
	}
	var payload model.TemporaryLoginPayload
	if err := common.UnmarshalJsonStr(flow.Payload, &payload); err != nil {
		return nil, nil, nil, 0, err
	}
	user, err := model.GetSelfUserById(flow.UserId)
	if err != nil {
		return nil, nil, nil, 0, err
	}
	if strings.TrimSpace(username) != user.Username || payload.RevokedAt != 0 || payload.SessionID == "" {
		return nil, nil, nil, 0, model.ErrAuthFlowInvalid
	}
	session, refreshSecret, err := newLoginSession(user.Id, payload.TargetAuthVersion, TemporaryLoginMethod, ip, userAgent)
	if err != nil {
		return nil, nil, nil, 0, err
	}
	session.SID = payload.SessionID
	session.ExpiresAt = time.Now().Add(TemporaryLoginSessionTTL).Unix()
	err = model.CreateUserSessionFromAuthFlow(token, model.AuthFlowPurposeTemporaryLogin, session, func(tx *gorm.DB, current *model.AuthFlow) error {
		if current.Payload != flow.Payload {
			return model.ErrAuthFlowInvalid
		}
		return model.ValidateTemporaryLoginIssuerWithTx(tx, payload.Authorization.AuthSessionIdentity)
	}, func(tx *gorm.DB, current *model.AuthFlow, state *model.UserVerificationState) error {
		if current.Payload != flow.Payload || state.Role != common.RoleCommonUser {
			return model.ErrAuthFlowInvalid
		}
		var target model.User
		if err := tx.Select("id", "username").First(&target, state.UserID).Error; err != nil {
			return err
		}
		if target.Username != strings.TrimSpace(username) {
			return model.ErrAuthFlowInvalid
		}
		// The administrator operation proof was consumed before this grant was issued.
		if payload.Authorization.Scope != VerificationScopeTemporaryLoginCreate || payload.Authorization.ProofID <= 0 {
			return model.ErrAuthFlowInvalid
		}
		return nil
	})
	if err != nil {
		return nil, nil, nil, 0, err
	}
	bundle, err := issueAuthBundle(session, session.SID+"."+refreshSecret, true)
	if err != nil {
		_, _ = model.RevokeUserSession(user.Id, session.SID, "token_issue_failed")
		return nil, nil, nil, 0, err
	}
	return bundle, user, &payload, flow.Id, nil
}
