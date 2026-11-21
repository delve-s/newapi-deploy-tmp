package requestrecord

import (
	"context"
	"errors"
	"testing"
	"time"

	"github.com/QuantumNous/new-api/common"
	"github.com/stretchr/testify/require"
)

func TestWriterNeverWaitsForBlockedStorageAndBoundsQueue(t *testing.T) {
	entered, release := make(chan struct{}, 1), make(chan struct{})
	w := NewWriter(func(*Record) error {
		select {
		case entered <- struct{}{}:
		default:
		}
		<-release
		return nil
	}, func(error) {})
	t.Cleanup(func() { close(release); require.NoError(t, w.Close(context.Background())) })
	completed := make(chan error, 1)
	go func() { completed <- w.Submit(&Record{RequestID: "first"}) }()
	select {
	case err := <-completed:
		require.NoError(t, err)
	case <-time.After(time.Second):
		t.Fatal("submission blocked on diagnostic storage")
	}
	select {
	case <-entered:
	case <-time.After(time.Second):
		t.Fatal("writer did not start")
	}
	accepted := 0
	for range 32 {
		if w.Submit(&Record{RequestID: "queued"}) == nil {
			accepted++
		}
	}
	require.Equal(t, 16, accepted)
	ctx, cancel := context.WithCancel(context.Background())
	cancel()
	require.ErrorIs(t, w.Close(ctx), context.Canceled)
	require.Error(t, w.Submit(&Record{RequestID: "after-close"}))
}

func TestWriterBoundsBytesAndReportsStorageFailure(t *testing.T) {
	failure := errors.New("disk unavailable")
	reported := make(chan error, 1)
	w := NewWriter(func(*Record) error { return failure }, func(err error) { reported <- err })
	require.Error(t, w.Submit(&Record{Original: Snapshot{Body: make(common.RawMessage, 16<<20)}}))
	require.NoError(t, w.Submit(&Record{RequestID: "failed"}))
	require.NoError(t, w.Close(context.Background()))
	require.ErrorIs(t, <-reported, failure)
}
