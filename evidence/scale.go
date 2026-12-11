package main

import (
	"crypto/sha256"
	"encoding/json"
	"errors"
	"math"
	"os"
	"time"
)

// Measure the work of a preprod-sized scan on distinct inputs under one fixed
// test nonce. Domain-separate the temporary stream from every event bundle.
func scale(e epochCheck, keyPath string) error {
	const count = 432000
	if e.ctx.First > math.MaxUint64-count {
		return errors.New("benchmark range overflow")
	}
	seed, err := e.readSeed(keyPath)
	if err != nil {
		return err
	}
	defer clear(seed)
	e.pin = sha256.Sum256(append([]byte("K0NGO scaling measurement"), e.pin[:]...))
	e.ctx.EpochLength = count
	e.ctx.End = e.ctx.First + count
	file, err := os.CreateTemp("", "k0ngo-scaling-*.slots")
	if err != nil {
		return err
	}
	defer file.Close()
	// Linux keeps the private file readable through its descriptor until close.
	if err := os.Remove(file.Name()); err != nil {
		return err
	}
	start := time.Now()
	if err := e.generate(seed, file); err != nil {
		return err
	}
	generateSeconds := time.Since(start).Seconds()
	size, err := file.Stat()
	if err != nil {
		return err
	}
	if _, err := file.Seek(0, 0); err != nil {
		return err
	}
	start = time.Now()
	res, err := e.verify(file)
	if err != nil {
		return err
	}
	return json.NewEncoder(os.Stdout).Encode(map[string]any{
		"workload": "fixed-nonce scaling only", "distinctSlots": res.Count, "bytes": size.Size(),
		"generateSeconds": generateSeconds, "verifySeconds": time.Since(start).Seconds(),
	})
}
