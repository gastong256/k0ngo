// Read length-prefixed native headers from the selected ImmutableDB range.
package main

import (
	"bytes"
	"encoding/binary"
	"errors"

	"github.com/blinklabs-io/gouroboros/ledger/conway"
)

type lineageView struct {
	First string `json:"first"`
	Last  string `json:"last"`
	Count int    `json:"count"`
}

func nativeLineage(wire []byte) (lineageView, error) {
	var out lineageView
	var slot, height uint64
	for len(wire) > 0 {
		if len(wire) < 2 || out.Count >= 8192 {
			return out, errors.New("unsupported lineage length")
		}
		n := int(binary.BigEndian.Uint16(wire))
		wire = wire[2:]
		if n == 0 || n > 4096 || n > len(wire) {
			return out, errors.New("invalid header length")
		}
		h, err := conway.NewConwayBlockHeaderFromCbor(wire[:n])
		if err != nil || !bytes.Equal(h.Cbor(), wire[:n]) {
			return out, errors.New("invalid native header")
		}
		digest := h.Hash().String()
		if out.Count == 0 {
			out.First = digest
		} else if h.PrevHash().String() != out.Last ||
			h.BlockNumber() != height+1 || h.SlotNumber() <= slot {
			return out, errors.New("discontinuous native ancestry")
		}
		out.Count++
		out.Last = digest
		slot, height = h.SlotNumber(), h.BlockNumber()
		wire = wire[n:]
	}
	if out.Count == 0 {
		return out, errors.New("missing native lineage")
	}
	return out, nil
}
