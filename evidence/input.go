// Size and shape checks shared by the native verifier and public wire tools.
package main

import (
	"bytes"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"os"
	"reflect"
	"syscall"
	"unicode/utf8"
)

const bundleBytes = len(magic) + 32 + 600*recordSize

func boundedRead(src io.Reader, limit int) ([]byte, error) {
	b, err := io.ReadAll(io.LimitReader(src, int64(limit)+1))
	if err != nil {
		return nil, fmt.Errorf("%w: read failed", unavailable)
	}
	if len(b) > limit {
		return nil, errors.New("input exceeds byte limit")
	}
	return b, nil
}

func boundedFile(path string, limit int, secret bool) ([]byte, error) {
	f, err := os.OpenFile(path, os.O_RDONLY|syscall.O_NONBLOCK|syscall.O_NOFOLLOW, 0)
	if err != nil {
		return nil, fmt.Errorf("%w: cannot open file", unavailable)
	}
	defer f.Close()
	st, err := f.Stat()
	if err != nil || !st.Mode().IsRegular() {
		return nil, fmt.Errorf("%w: expected a regular file", unavailable)
	}
	if secret && st.Mode().Perm()&0077 != 0 {
		return nil, errors.New("private key requires owner-only permissions")
	}
	if st.Size() > int64(limit) {
		return nil, errors.New("input exceeds byte limit")
	}
	return boundedRead(f, limit)
}

// Walk the bounded document once to reject duplicate decoded object keys.
// Go's ordinary decoder silently merges them and matches field names without case.
func uniqueValue(d *json.Decoder, depth int) error {
	t, err := d.Token()
	if err != nil || depth > 20 {
		return errors.New("invalid JSON value or nesting")
	}
	switch t {
	case json.Delim('{'):
		keys := make(map[string]bool)
		for d.More() {
			k, err := d.Token()
			s, ok := k.(string)
			if err != nil || !ok || keys[s] {
				return errors.New("invalid or duplicate JSON field")
			}
			keys[s] = true
			if err := uniqueValue(d, depth+1); err != nil {
				return err
			}
		}
	case json.Delim('['):
		for d.More() {
			if err := uniqueValue(d, depth+1); err != nil {
				return err
			}
		}
	default:
		return nil
	}
	_, err = d.Token()
	return err
}

func jsonTree(b []byte) any {
	d := json.NewDecoder(bytes.NewReader(b))
	d.UseNumber()
	var v any
	_ = d.Decode(&v) // Both callers have already validated or encoded these bytes.
	return v
}

func strictJSON(b []byte, v any) error {
	if !utf8.Valid(b) {
		return errors.New("invalid JSON text")
	}
	d := json.NewDecoder(bytes.NewReader(b))
	d.UseNumber()
	if err := uniqueValue(d, 0); err != nil {
		return err
	}
	if _, err := d.Token(); err != io.EOF || json.Unmarshal(b, v) != nil {
		return errors.New("malformed or trailing JSON")
	}
	// Require exactly the named fields and their wire types, including decimal
	// strings. JSON whitespace and ordering are immaterial to the typed message.
	wire, err := json.Marshal(v)
	if err != nil || !reflect.DeepEqual(jsonTree(b), jsonTree(wire)) {
		return errors.New("missing, unexpected or noncanonical field")
	}
	return nil
}
