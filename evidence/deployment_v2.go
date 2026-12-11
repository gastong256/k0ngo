// The profile fixes the entropy chain and timing rule. Deployment data also
// commits to one settlement incarnation, covered context source and authority.
package main

import (
	"errors"
	"math"

	"github.com/blinklabs-io/gouroboros/cbor"
)

const preprodShelleyMs = 1655769600000
const preprodShelleyPoint = "c971bfb21d2732457f9febf79d9b02b20b9a3bef12c561a78b818bcb8b35a574"

type deploymentV2 struct {
	deploymentV1
	Profile         uint8  `json:"profile"`
	Template        string `json:"templateHash"`
	AttestorKey     string `json:"attestorKey"`
	Origin          uint64 `json:"settlementOriginMs,string"`
	SettlementPoint string `json:"settlementCheckpointHash"`
}

func profileGenesis(profile uint8, genesis string) bool {
	return profile == 1 && genesis != preprodShelleyGenesis || profile == 2 && genesis == preprodShelleyGenesis
}

func (d deploymentV2) data() ([]byte, error) {
	if d.Version != 2 || !profileGenesis(d.Profile, d.Settlement) ||
		d.Origin < preprodShelleyMs || d.Origin > math.MaxInt64 || d.Origin%1000 != 0 ||
		(d.Profile == 2) != (d.SettlementPoint == preprodShelleyPoint) ||
		d.Profile == 2 && d.Origin != preprodShelleyMs ||
		d.Start < preprodShelleyMs || d.Start > math.MaxInt64 || d.Slot > math.MaxInt64 {
		return nil, errors.New("unsupported v2 profile, clock or checkpoint")
	}
	fields := []any{d.Version, d.Profile}
	for _, f := range []struct {
		text string
		size int
	}{
		{d.Template, 28}, {d.Settings, 28}, {d.AttestorKey, 32}, {d.Settlement, 32},
	} {
		b, err := rawHex(f.text, f.size)
		if err != nil {
			return nil, err
		}
		fields = append(fields, b)
	}
	point, err := rawHex(d.SettlementPoint, 32)
	if err != nil {
		return nil, err
	}
	reset, err := rawHex(d.Reset, 32)
	if err != nil {
		return nil, err
	}
	checkpoint, err := rawHex(d.Checkpoint, 32)
	if err != nil {
		return nil, err
	}
	fee, err := d.Fee.data()
	if err != nil {
		return nil, err
	}
	fields = append(fields, d.Origin, point, reset, d.Start, d.Slot, checkpoint, fee)
	return cbor.NewConstructorEncoder(0, fields).MarshalCBOR()
}
