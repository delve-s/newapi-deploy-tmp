//go:build !linux

package main

import "errors"

func lockStore(directory string) (func(), error) {
	return nil, errors.New("production receipt locking requires Linux")
}
