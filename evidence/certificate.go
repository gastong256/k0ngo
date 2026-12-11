// The v1 event wire interface for the native evidence producer. Issuance must
// separately authenticate the context, full proof bundle and prospective anchor.
package main

import (
	"crypto/ed25519"
	"errors"
	"fmt"

	"github.com/blinklabs-io/gouroboros/cbor"
)

const preprodShelleyGenesis = "162d29c4e1cf6b8a84f2d692e67a3ac6bc7851bc3e6e4afe64d15778bed8bd86"

type EventV1 struct {
	Version         uint8  `json:"version"`
	DeploymentID    string `json:"deploymentId"`
	Settlement      string `json:"settlementGenesis"`
	CoveredReset    string `json:"coveredReset"`
	Pool            string `json:"pool"`
	Epoch           uint64 `json:"epoch,string"`
	First           uint64 `json:"firstSlot,string"`
	End             uint64 `json:"endExclusive,string"`
	VRFKeyHash      string `json:"vrfKeyHash"`
	ContextDigest   string `json:"contextDigest"`
	EvidenceDigest  string `json:"evidenceDigest"`
	AnchorHash      string `json:"anchorHash"`
	VerifierVersion uint8  `json:"verifierVersion"`
	AttestorKey     string `json:"attestorKey"`
	Result          *uint8 `json:"result"` // Absence must not default to zero.
}

func (e EventV1) SigningBytes() ([]byte, error) {
	if e.Settlement != preprodShelleyGenesis {
		return nil, errors.New("unsupported v1 settlement")
	}
	return e.signingBytes(1, 0)
}

type EventV2 struct {
	EventV1
	Profile uint8 `json:"profile"`
}

func (e EventV2) SigningBytes() ([]byte, error) {
	if !profileGenesis(e.Profile, e.Settlement) {
		return nil, errors.New("unsupported v2 settlement")
	}
	return e.signingBytes(2, e.Profile)
}

func (e EventV1) signingBytes(version, profile uint8) ([]byte, error) {
	if e.Version != version || e.VerifierVersion != version ||
		e.Epoch < 3 || e.Epoch > 1<<32-1 || e.First != e.Epoch*600 || e.End != e.First+600 ||
		e.Result == nil || *e.Result > 1 {
		return nil, errors.New("unsupported event or incomplete interval")
	}
	// Decode each public byte field before CBOR encoding. Text hex is never signed.
	values := []any{e.Version}
	if version == 2 {
		values = append(values, profile)
	}
	addHex := func(label, value string, size int) error {
		b, err := rawHex(value, size)
		if err != nil {
			return fmt.Errorf("%s: %w", label, err)
		}
		values = append(values, b)
		return nil
	}
	for _, field := range []struct {
		label, value string
		size         int
	}{
		{"deployment", e.DeploymentID, 32}, {"settlement", e.Settlement, 32},
		{"covered reset", e.CoveredReset, 32}, {"pool", e.Pool, 28},
	} {
		if err := addHex(field.label, field.value, field.size); err != nil {
			return nil, err
		}
	}
	values = append(values, e.Epoch, e.First, e.End)
	for _, field := range []struct{ label, value string }{
		{"VRF key hash", e.VRFKeyHash}, {"context digest", e.ContextDigest},
		{"evidence digest", e.EvidenceDigest}, {"anchor", e.AnchorHash},
	} {
		if err := addHex(field.label, field.value, 32); err != nil {
			return nil, err
		}
	}
	values = append(values, e.VerifierVersion)
	if err := addHex("attestor key", e.AttestorKey, ed25519.PublicKeySize); err != nil {
		return nil, err
	}
	values = append(values, *e.Result)
	data, err := cbor.NewConstructorEncoder(0, values).MarshalCBOR()
	if err != nil {
		return nil, err
	}
	return append([]byte(fmt.Sprintf("K0NGO/EVENT/%d", version)), data...), nil
}
