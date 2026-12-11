package main

import (
	"bytes"
	"encoding/binary"
	"encoding/hex"
	"errors"
	"math"
	"os"

	"github.com/blinklabs-io/gouroboros/ledger/conway"
	"github.com/blinklabs-io/gouroboros/vrf"
	"golang.org/x/crypto/blake2b"
)

// Match a Haskell-produced header byte-for-byte at the node's immutable point.
// The caller also scans the entire bundle and compares the CLI schedule.
func matchHeader(e *epochCheck, proofsPath, headerPath string) error {
	wire, err := os.ReadFile(headerPath)
	if err != nil {
		return err
	}
	hash := blake2b.Sum256(wire)
	if hex.EncodeToString(hash[:]) != e.ctx.PointHash {
		return errors.New("header differs from immutable point hash")
	}
	h, err := conway.NewConwayBlockHeaderFromCbor(wire)
	if err != nil {
		return err
	}
	b := h.Body
	if b.Slot != e.ctx.PointSlot || b.BlockNumber != e.ctx.PointBlock ||
		b.IssuerVkey.Hash().String() != e.ctx.PoolID || !bytes.Equal(b.VrfKey, e.key) {
		return errors.New("native header slot or issuer mismatch")
	}
	proofs, err := os.Open(proofsPath)
	if err != nil {
		return err
	}
	defer proofs.Close()
	var record [recordSize]byte
	if b.Slot-e.ctx.First > uint64((math.MaxInt64-int64(len(magic))-32)/recordSize) {
		return errors.New("record offset too large")
	}
	offset := int64(len(magic)+32) + int64(b.Slot-e.ctx.First)*recordSize
	if _, err := proofs.ReadAt(record[:], offset); err != nil {
		return err
	}
	if binary.BigEndian.Uint64(record[:8]) != b.Slot || !bytes.Equal(record[8:], b.VrfResult.Proof) {
		return errors.New("proof differs from native header")
	}
	input, err := vrf.MkInputVrfFromNonce(b.Slot, e.nonce)
	if err != nil {
		return err
	}
	output, err := vrf.VerifyAndHash(e.key, b.VrfResult.Proof, input)
	if err != nil || !bytes.Equal(output, b.VrfResult.Output) {
		return errors.New("verified output differs from native header")
	}
	win, err := e.election.CheckVRFOutput(output)
	if err != nil || !win {
		return errors.New("native header slot did not win")
	}
	return nil
}
