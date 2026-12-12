// Secret-free codecs for the local evidence operator.
package main

import (
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"math"
	"os"

	"github.com/blinklabs-io/gouroboros/cbor"
	"github.com/blinklabs-io/gouroboros/ledger/common"
	"github.com/blinklabs-io/gouroboros/ledger/conway"
)

type deploymentV1 struct {
	Version    uint8     `json:"version"`
	Settlement string    `json:"settlementGenesis"`
	Settings   string    `json:"settingsPolicy"`
	Reset      string    `json:"coveredReset"`
	Start      uint64    `json:"systemStartMs,string"`
	Slot       uint64    `json:"checkpointSlot,string"`
	Checkpoint string    `json:"checkpointHash"`
	Fee        wirePayee `json:"feeAddress"`
}

func (d deploymentV1) data() ([]byte, error) {
	if d.Version != 1 || d.Settlement != preprodShelleyGenesis || d.Start < 1655769600000 ||
		d.Start > math.MaxInt64 || d.Slot > math.MaxInt64 {
		return nil, errors.New("unsupported deployment")
	}
	genesis, _ := rawHex(d.Settlement, 32)
	fields := []any{d.Version, genesis}
	for _, f := range []struct {
		s string
		n int
	}{{d.Settings, 28}, {d.Reset, 32}} {
		b, err := rawHex(f.s, f.n)
		if err != nil {
			return nil, err
		}
		fields = append(fields, b)
	}
	checkpoint, err := rawHex(d.Checkpoint, 32)
	if err != nil {
		return nil, err
	}
	fee, err := d.Fee.data()
	if err != nil {
		return nil, err
	}
	fields = append(fields, d.Start, d.Slot, checkpoint, fee)
	return cbor.NewConstructorEncoder(0, fields).MarshalCBOR()
}

type wirePayee struct {
	Payment string `json:"paymentKey"`
	Stake   *struct {
		Kind string `json:"kind"`
		Hash string `json:"hash"`
	} `json:"stake"`
}

func (p wirePayee) data() (cbor.ConstructorEncoder, error) {
	payment, err := rawHex(p.Payment, 28)
	if err != nil {
		return cbor.ConstructorEncoder{}, err
	}
	ctor := func(i uint, fields ...any) cbor.ConstructorEncoder { return cbor.NewConstructorEncoder(i, fields) }
	stake := ctor(1)
	if s := p.Stake; s != nil {
		h, err := rawHex(s.Hash, 28)
		if err != nil {
			return cbor.ConstructorEncoder{}, err
		}
		index, ok := map[string]uint{"key": 0, "script": 1}[s.Kind]
		if !ok {
			return cbor.ConstructorEncoder{}, errors.New("unsupported fee address")
		}
		stake = ctor(0, ctor(0, ctor(index, h)))
	}
	return ctor(0, ctor(0, payment), stake), nil
}

type blockView struct {
	Slot    uint64            `json:"slot"`
	Height  uint64            `json:"height"`
	Hash    string            `json:"hash"`
	Parent  string            `json:"parent"`
	Anchors map[string]string `json:"anchors"`
}

// Read the original map, including repeated labels that a ledger projection
// can collapse. Only an unambiguous 32-byte value is eligible for an anchor.
func anchorValue(wire []byte) []byte {
	decoded, err := common.DecodeMetadatumRaw(wire)
	m, ok := decoded.(common.MetaMap)
	if err != nil || !ok {
		return nil
	}
	var result []byte
	for _, p := range m.Pairs {
		key, ok := p.Key.(common.MetaInt)
		if !ok || !key.Value.IsUint64() || key.Value.Uint64() != 1261456967 {
			continue
		}
		v, ok := p.Value.(common.MetaBytes)
		if !ok || len(v.Value) != 32 || result != nil {
			return nil
		}
		result = v.Value
	}
	return result
}

// ImmutableDB chunks contain the hard-fork wrapper [era, block]. The pinned
// decoder checks the hash of the four body components against the header.
func nativeBlock(data []byte) (blockView, error) {
	var wrap struct {
		cbor.StructAsArray
		Era   uint
		Block cbor.RawMessage
	}
	if _, err := cbor.DecodeExact(data, &wrap); err != nil || wrap.Era != conway.BlockTypeConway {
		return blockView{}, errors.New("unsupported native block envelope")
	}
	b, err := conway.NewConwayBlockFromCbor(wrap.Block)
	if err != nil {
		return blockView{}, errors.New("invalid native block")
	}
	out := blockView{b.SlotNumber(), b.BlockNumber(), b.Hash().String(), b.PrevHash().String(), map[string]string{}}
	for _, tx := range b.Transactions() {
		m, ok := tx.Metadata().(common.MetaMap)
		if !tx.IsValid() || !ok {
			continue
		}
		value := anchorValue(m.Cbor())
		if value == nil {
			continue
		}
		aux := tx.AuxiliaryData()
		h := tx.AuxDataHash()
		if aux == nil || h == nil || common.Blake2b256Hash(aux.Cbor()) != *h {
			return blockView{}, errors.New("metadata differs from transaction body commitment")
		}
		out.Anchors[tx.Id().String()] = hex.EncodeToString(value)
	}
	return out, nil
}

// Read event selectors from the Active output of a confirmed, independently
// identified policy. Its applied spending validator authenticates the full Terms.
func activeView(raw []byte) (map[string]any, error) {
	var active cbor.ConstructorDecoder
	var inner []cbor.ConstructorDecoder
	if _, err := cbor.DecodeExact(raw, &active); err != nil || active.Tag() != 1 ||
		active.DecodeFields(&inner) != nil || len(inner) != 1 || inner[0].Tag() != 0 {
		return nil, errors.New("expected Active(Terms)")
	}
	var t struct {
		cbor.StructAsArray
		Policy, Deployment           []byte
		Provider, Buyer, Beneficiary cbor.RawMessage
		Pool                         []byte
		Epoch, Quote                 uint64
		Attestor                     []byte
	}
	if inner[0].DecodeFields(&t) != nil || len(t.Policy) != 28 || len(t.Deployment) != 32 ||
		len(t.Pool) != 28 || len(t.Attestor) != 32 || t.Epoch < 3 || t.Epoch > math.MaxUint32 ||
		t.Quote > math.MaxInt64 {
		return nil, errors.New("malformed Active terms")
	}
	address, err := common.NewAddressFromBytes(append([]byte{0x70}, t.Policy...))
	if err != nil {
		return nil, err
	}
	return map[string]any{"policyId": hex.EncodeToString(t.Policy), "deploymentId": hex.EncodeToString(t.Deployment),
		"pool": hex.EncodeToString(t.Pool), "epoch": fmt.Sprint(t.Epoch), "attestorKey": hex.EncodeToString(t.Attestor),
		"quoteUntilMs": t.Quote, "address": address.String(), "beneficiaryCbor": hex.EncodeToString(t.Beneficiary)}, nil
}

func publicWire(name string) error {
	limit := 8192
	if name == "native-lineage" {
		limit = 16 * 1024 * 1024
	}
	if name == "native-block" {
		limit = 128 * 1024
	}
	data, err := boundedRead(os.Stdin, limit)
	if err != nil {
		return err
	}
	switch name {
	case "active-view":
		view, err := activeView(data)
		if err != nil {
			return err
		}
		return json.NewEncoder(os.Stdout).Encode(view)
	case "native-lineage":
		view, err := nativeLineage(data)
		if err != nil {
			return err
		}
		return json.NewEncoder(os.Stdout).Encode(view)
	case "native-block":
		view, err := nativeBlock(data)
		if err != nil {
			return err
		}
		return json.NewEncoder(os.Stdout).Encode(view)
	case "v2-event-bytes":
		var e EventV2
		if err := strictJSON(data, &e); err != nil {
			return err
		}
		message, err := e.SigningBytes()
		if err != nil {
			return err
		}
		return json.NewEncoder(os.Stdout).Encode(hex.EncodeToString(message))
	case "v2-deployment-id", "v2-deployment-cbor":
		var d deploymentV2
		if err := strictJSON(data, &d); err != nil {
			return err
		}
		wire, err := d.data()
		if err != nil {
			return err
		}
		if name == "v2-deployment-id" {
			sum := sha256.Sum256(append([]byte("K0NGO/DEPLOY/2"), wire...))
			wire = sum[:]
		}
		return json.NewEncoder(os.Stdout).Encode(hex.EncodeToString(wire))
	case "event-bytes":
		var event EventV1
		if err := strictJSON(data, &event); err != nil {
			return err
		}
		b, err := event.SigningBytes()
		if err != nil {
			return err
		}
		return json.NewEncoder(os.Stdout).Encode(hex.EncodeToString(b))
	case "seed-cbor":
		var seed struct {
			Tx    string `json:"txId"`
			Index uint16 `json:"outputIndex"`
		}
		if err := strictJSON(data, &seed); err != nil {
			return err
		}
		tx, err := rawHex(seed.Tx, 32)
		if err != nil {
			return err
		}
		wire, err := cbor.NewConstructorEncoder(0, []any{tx, seed.Index}).MarshalCBOR()
		if err != nil {
			return err
		}
		return json.NewEncoder(os.Stdout).Encode(hex.EncodeToString(wire))
	default:
		var d deploymentV1
		if err := strictJSON(data, &d); err != nil {
			return err
		}
		wire, err := d.data()
		if err != nil {
			return err
		}
		if name == "deployment-cbor" {
			return json.NewEncoder(os.Stdout).Encode(hex.EncodeToString(wire))
		}
		return json.NewEncoder(os.Stdout).Encode(fmt.Sprintf("%x", sha256.Sum256(append([]byte("K0NGO/DEPLOY/1"), wire...))))
	}
}
