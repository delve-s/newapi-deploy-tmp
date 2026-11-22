package requestrecord

import (
	"context"
	"crypto/sha256"
	"crypto/tls"
	"encoding/hex"
	"errors"
	"net"
	"net/http"
	"net/http/httptrace"
	"strings"
	"sync"
	"time"
)

// Transport contains only diagnostic facts, never URLs, headers, bodies or
// raw errors. A completed write does not prove that the vendor created a task.
// False event flags mean "not observed by Do's return", not proof that an
// asynchronous write never ran; a response can arrive before its body is sent.
type Transport struct {
	EndpointSHA256     string `json:"endpoint_sha256"`
	ConnectionAcquired bool   `json:"connection_acquired"`
	ConnectionReused   bool   `json:"connection_reused"`
	HeadersWritten     bool   `json:"headers_written"`
	RequestWritten     bool   `json:"request_written"`
	WriteAttempts      int    `json:"write_attempts"`
	WriteErrors        int    `json:"write_errors"`
	FirstResponseByte  bool   `json:"first_response_byte"`
	ResponseReceived   bool   `json:"response_received"`
	StatusCode         int    `json:"status_code,omitempty"`
	Protocol           string `json:"protocol,omitempty"`
	ErrorKind          string `json:"error_kind,omitempty"`
	ElapsedMS          int64  `json:"elapsed_ms"`
}

// TransportObservation owns callback state separately from the saved record:
// net/http callbacks may run after Do returns and after storage is queued.
type TransportObservation struct {
	mu      sync.Mutex
	started time.Time
	state   Transport
}

func ObserveTransport(request *http.Request) (*http.Request, *TransportObservation) {
	originAndPath := strings.ToLower(request.URL.Scheme+"://"+request.URL.Host) + request.URL.EscapedPath()
	digest := sha256.Sum256([]byte(originAndPath))
	observation := &TransportObservation{started: time.Now(), state: Transport{EndpointSHA256: hex.EncodeToString(digest[:])}}
	trace := &httptrace.ClientTrace{
		GotConn: func(info httptrace.GotConnInfo) {
			observation.mu.Lock()
			defer observation.mu.Unlock()
			observation.state.ConnectionAcquired = true
			observation.state.ConnectionReused = info.Reused
		},
		WroteHeaders: func() {
			observation.mu.Lock()
			defer observation.mu.Unlock()
			observation.state.HeadersWritten = true
		},
		WroteRequest: func(info httptrace.WroteRequestInfo) {
			observation.mu.Lock()
			defer observation.mu.Unlock()
			observation.state.WriteAttempts++
			if info.Err != nil {
				observation.state.WriteErrors++
			} else {
				observation.state.RequestWritten = true
			}
		},
		GotFirstResponseByte: func() {
			observation.mu.Lock()
			defer observation.mu.Unlock()
			observation.state.FirstResponseByte = true
		},
	}
	return request.WithContext(httptrace.WithClientTrace(request.Context(), trace)), observation
}

// Finish returns an owned snapshot, not state shared with transport callbacks.
// A first response byte may belong to a 1xx response; only Do's response proves
// that a final HTTP response was returned to the relay.
func (o *TransportObservation) Finish(response *http.Response, err error) *Transport {
	o.mu.Lock()
	snapshot := o.state
	o.mu.Unlock()
	snapshot.ElapsedMS = time.Since(o.started).Milliseconds()
	if response != nil {
		snapshot.ResponseReceived = true
		snapshot.StatusCode = response.StatusCode
		switch response.Proto {
		case "HTTP/1.0", "HTTP/1.1", "HTTP/2.0", "HTTP/3.0":
			snapshot.Protocol = response.Proto
		}
	}
	if err != nil {
		var dnsError *net.DNSError
		var operationError *net.OpError
		var certificateError *tls.CertificateVerificationError
		var timeoutError net.Error
		switch {
		case errors.Is(err, context.Canceled):
			snapshot.ErrorKind = "canceled"
		case errors.Is(err, context.DeadlineExceeded):
			snapshot.ErrorKind = "timeout"
		case errors.As(err, &dnsError):
			snapshot.ErrorKind = "dns"
		case errors.As(err, &certificateError):
			snapshot.ErrorKind = "tls"
		case errors.As(err, &timeoutError) && timeoutError.Timeout():
			snapshot.ErrorKind = "timeout"
		case errors.As(err, &operationError) && operationError.Op == "dial":
			snapshot.ErrorKind = "connect"
		default:
			snapshot.ErrorKind = "transport"
		}
	}
	return &snapshot
}
