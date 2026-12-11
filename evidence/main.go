package main

import (
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"path/filepath"
)

func generate(e *epochCheck, key, path string) error {
	seed, err := e.readSeed(key)
	if err != nil {
		return err
	}
	defer clear(seed)
	tmp, err := os.CreateTemp(filepath.Dir(path), ".slot-proofs-*")
	if err != nil {
		return err
	}
	defer os.Remove(tmp.Name())
	if err := e.generate(seed, tmp); err != nil {
		tmp.Close()
		return err
	}
	if err := tmp.Close(); err != nil {
		return err
	}
	return os.Rename(tmp.Name(), path)
}

func run(args []string) error {
	const usage = "usage: praos verify CTX PIN PROOFS | generate CTX PIN KEY PROOFS | match-header CTX PIN PROOFS HEADER | scale CTX PIN KEY"
	if len(args) < 1 {
		return errors.New(usage)
	}
	switch args[0] {
	case "verify", "scale":
		if len(args) != 4 {
			return errors.New(usage)
		}
	case "generate", "match-header":
		if len(args) != 5 {
			return errors.New(usage)
		}
	default:
		return errors.New(usage)
	}
	e, err := loadContext(args[1], args[2])
	if err != nil {
		return err
	}
	if args[0] == "scale" {
		return scale(*e, args[3])
	}
	if args[0] == "match-header" {
		return matchHeader(e, args[3], args[4])
	}
	if args[0] == "generate" {
		return generate(e, args[3], args[4])
	}
	f, err := os.Open(args[3])
	if err != nil {
		return fmt.Errorf("%w: evidence file unreadable", unavailable)
	}
	defer f.Close()
	out, err := e.verify(f)
	if err != nil {
		return err
	}
	return json.NewEncoder(os.Stdout).Encode(out)
}

func main() {
	if err := run(os.Args[1:]); err != nil {
		outcome, code := "INVALID", 2
		if errors.Is(err, unavailable) {
			outcome, code = "INDETERMINATE", 3
		}
		_ = json.NewEncoder(os.Stdout).Encode(map[string]string{"outcome": outcome, "reason": fmt.Sprint(err)})
		os.Exit(code)
	}
}
