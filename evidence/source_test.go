package main

import (
	"bytes"
	"encoding/binary"
	"testing"
)

func TestMetadataLabelMustBeUniqueRawBytes(t *testing.T) {
	key := binary.BigEndian.AppendUint32([]byte{0x1a}, 1261456967)
	value := bytes.Repeat([]byte{0x23}, 32)
	pair := append(append(key, 0x58, 0x20), value...)
	one := append([]byte{0xa1}, pair...)
	if !bytes.Equal(anchorValue(one), value) {
		t.Fatal("raw anchor rejected")
	}
	for _, invalid := range [][]byte{
		append(append([]byte{0xa2}, pair...), pair...),
		append(append([]byte{0xa1}, key...), 0x61, 0x00),
		append(one, 0xff),
	} {
		if anchorValue(invalid) != nil {
			t.Fatal("ambiguous or malformed anchor accepted")
		}
	}
}
