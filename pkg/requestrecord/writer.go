package requestrecord

import (
	"context"
	"errors"
	"sync"
)

// Writer isolates slow or failed diagnostic storage from relay responses.
// Only owned, redacted snapshots cross this boundary; never a Gin context or
// an HTTP body reader. Both queued count and bytes are bounded.
type Writer struct {
	mu     sync.Mutex
	queue  chan *Record
	done   chan struct{}
	bytes  int
	closed bool
}

func NewWriter(save func(*Record) error, report func(error)) *Writer {
	w := &Writer{queue: make(chan *Record, 16), done: make(chan struct{})}
	go func() {
		defer close(w.done)
		for record := range w.queue {
			if err := save(record); err != nil {
				report(err)
			}
			w.mu.Lock()
			w.bytes -= recordSize(record)
			w.mu.Unlock()
		}
	}()
	return w
}

func recordSize(record *Record) int {
	size := len(record.Original.Body) + 4096
	for _, attempt := range record.Attempts {
		size += len(attempt.Body.Body) + 1024
	}
	return size
}

// Submit transfers ownership on success and never waits for storage or space.
func (w *Writer) Submit(record *Record) error {
	w.mu.Lock()
	defer w.mu.Unlock()
	size := recordSize(record)
	if w.closed || w.bytes+size > 16<<20 {
		return errors.New("video request recording queue unavailable")
	}
	select {
	case w.queue <- record:
		w.bytes += size
		return nil
	default:
		return errors.New("video request recording queue full")
	}
}

func (w *Writer) Close(ctx context.Context) error {
	w.mu.Lock()
	if !w.closed {
		w.closed = true
		close(w.queue)
	}
	w.mu.Unlock()
	select {
	case <-w.done:
		return nil
	case <-ctx.Done():
		return ctx.Err()
	}
}
