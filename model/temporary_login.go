package model

import (
	"time"

	"github.com/QuantumNous/new-api/common"
	"github.com/google/uuid"
	"gorm.io/gorm"
)

const TemporaryLoginMethod = "temporary_password"

const (
	temporaryLoginActiveLimit   = 1
	temporaryLoginIssuanceLimit = 5
)

// TemporaryLoginPayload is server-owned delegation state, never a client claim.
// The session reference allows targeted revocation without touching other logins.
type TemporaryLoginPayload struct {
	Authorization     AuthFlowAuthorization `json:"authorization"`
	TargetAuthVersion int64                 `json:"target_auth_version"`
	SessionID         string                `json:"session_id"`
	RevokedAt         int64                 `json:"revoked_at,omitempty"`
	RevokedBy         int                   `json:"revoked_by,omitempty"`
}

// TemporaryLoginAuditForSession links an authenticated delegation to its
// persisted issuer. The target and session IDs come from validated server state.
func TemporaryLoginAuditForSession(session *UserSession) (*AuditDelegation, error) {
	if session == nil || session.LoginMethod != TemporaryLoginMethod || session.UserID <= 0 || session.SID == "" {
		return nil, ErrAuthFlowInvalid
	}
	var flows []AuthFlow
	err := DB.Select("id", "payload").Where("purpose = ? AND user_id = ? AND consumed_at >= ?",
		AuthFlowPurposeTemporaryLogin, session.UserID, time.Unix(session.CreatedAt, 0).Add(-time.Minute)).
		Find(&flows).Error
	if err != nil {
		return nil, err
	}
	for _, flow := range flows {
		var payload TemporaryLoginPayload
		if err := common.UnmarshalJsonStr(flow.Payload, &payload); err != nil {
			continue
		}
		if payload.SessionID == session.SID && payload.Authorization.UserID > 0 {
			return &AuditDelegation{GrantID: flow.Id, AdministratorID: payload.Authorization.UserID, TargetUserID: session.UserID}, nil
		}
	}
	return nil, ErrAuthFlowInvalid
}

func ValidateTemporaryLoginIssuerWithTx(tx *gorm.DB, identity AuthSessionIdentity) error {
	if _, pat := ParseAccessTokenSessionID(identity.SessionID); pat {
		return ErrAuthFlowInvalid
	}
	if err := ValidateAuthSessionWithTx(tx, identity); err != nil {
		return err
	}
	var actor User
	if err := tx.Select("id", "role", "status").First(&actor, identity.UserID).Error; err != nil {
		return err
	}
	if actor.Role != common.RoleRootUser || actor.Status != common.UserStatusEnabled {
		return ErrAuthFlowInvalid
	}
	return nil
}

func CreateTemporaryLoginGrant(authorization *AuthFlowAuthorization, targetID int, ttl time.Duration) (string, *AuthFlow, error) {
	if authorization == nil || authorization.ProofID <= 0 || targetID <= 0 || ttl <= 0 {
		return "", nil, ErrAuthFlowInvalid
	}
	var token string
	var flow *AuthFlow
	err := DB.Transaction(func(tx *gorm.DB) error {
		if err := ValidateTemporaryLoginIssuerWithTx(tx, authorization.AuthSessionIdentity); err != nil {
			return err
		}
		target, err := getUserVerificationState(tx, targetID, true)
		if err != nil {
			return err
		}
		if target.Role != common.RoleCommonUser || target.Status != common.UserStatusEnabled {
			return ErrAuthFlowInvalid
		}
		encoded, err := common.Marshal(TemporaryLoginPayload{Authorization: *authorization, TargetAuthVersion: target.AuthVersion, SessionID: uuid.NewString()})
		if err != nil {
			return err
		}
		token, flow, err = createAuthFlowWithTx(tx, AuthFlowCreate{Purpose: AuthFlowPurposeTemporaryLogin, UserId: targetID, SessionId: authorization.SessionID, Payload: string(encoded), ExpiresAt: time.Now().Add(ttl)})
		return err
	})
	return token, flow, err
}

func ListTemporaryLoginGrants(targetID int) ([]AuthFlow, error) {
	var flows []AuthFlow
	err := DB.Where("purpose = ? AND user_id = ? AND created_at > ?", AuthFlowPurposeTemporaryLogin, targetID, time.Now().Add(-24*time.Hour)).Order("id DESC").Limit(100).Find(&flows).Error
	return flows, err
}

// RevokeTemporaryLoginGrant first closes redemption under the same flow-row
// serialization used by redemption. Session revocation is retryable and must
// succeed before the caller reports success, including on repeated requests.
func RevokeTemporaryLoginGrant(identity AuthSessionIdentity, targetID int, grantID int64) error {
	var payload TemporaryLoginPayload
	err := DB.Transaction(func(tx *gorm.DB) error {
		// First write prevents SQLite read-lock upgrade races, just like ConsumeAuthFlow.
		result := tx.Model(&AuthFlow{}).Where("id = ? AND user_id = ? AND purpose = ?", grantID, targetID, AuthFlowPurposeTemporaryLogin).Update("expires_at", time.Now())
		if result.Error != nil {
			return result.Error
		}
		if err := ValidateTemporaryLoginIssuerWithTx(tx, identity); err != nil {
			return err
		}
		var flow AuthFlow
		if err := tx.Where("id = ? AND user_id = ? AND purpose = ?", grantID, targetID, AuthFlowPurposeTemporaryLogin).First(&flow).Error; err != nil {
			return err
		}
		if err := common.UnmarshalJsonStr(flow.Payload, &payload); err != nil {
			return err
		}
		if payload.RevokedAt == 0 {
			payload.RevokedAt = time.Now().Unix()
			payload.RevokedBy = identity.UserID
		}
		encoded, err := common.Marshal(payload)
		if err != nil {
			return err
		}
		return tx.Model(&flow).Update("payload", string(encoded)).Error
	})
	if err != nil {
		return err
	}
	_, err = RevokeUserSession(targetID, payload.SessionID, "temporary_login_revoked")
	return err
}
