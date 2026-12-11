// Package main checks one complete Conway epoch against an operator-pinned context.
package main

import (
	"bufio"
	"bytes"
	"crypto/sha256"
	"encoding/binary"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"math"
	"math/big"
	"os"

	"github.com/blinklabs-io/gouroboros/consensus"
	"github.com/blinklabs-io/gouroboros/ledger/common"
	"github.com/blinklabs-io/gouroboros/vrf"
	"golang.org/x/crypto/blake2b"
)

const magic = "K0NGO-R1"
const recordSize = 8 + vrf.ProofSize

// The bytes of the entire context file, including provenance, are pinned by the
// local observation authority, independently of the pool's proof file.
type Context struct {
	ResetID       string            `json:"resetId"`
	Profile       string            `json:"profile"`
	Genesis       map[string]string `json:"genesis"`
	NetworkMagic  uint32            `json:"networkMagic"`
	SystemStartMS int64             `json:"systemStartMs"`
	SecurityParam uint64            `json:"securityParam"`
	SlotLengthMS  uint64            `json:"slotLengthMs"`
	Coefficient   []uint64          `json:"activeSlotsCoeff"`
	Era           string            `json:"era"`
	Major         uint64            `json:"protocolMajor"`
	Minor         uint64            `json:"protocolMinor"`
	PointHash     string            `json:"pointHash"`
	PointSlot     uint64            `json:"pointSlot"`
	PointBlock    uint64            `json:"pointBlock"`
	Epoch         uint64            `json:"epoch"`
	EpochLength   uint64            `json:"epochLength"`
	First         uint64            `json:"firstSlot"`
	End           uint64            `json:"endExclusive"`
	NonceHex      string            `json:"epochNonce"`
	Snapshot      string            `json:"snapshot"`
	PoolID        string            `json:"poolId"`
	KeyHex        string            `json:"vrfPublicKey"`
	KeyHash       string            `json:"registeredVrfHash"`
	PoolStake     uint64            `json:"poolStake"`
	TotalStake    uint64            `json:"totalActiveStake"`
	Observation   string            `json:"observationSha256"`
}

type epochCheck struct {
	ctx      Context
	pin      [32]byte
	nonce    common.Nonce
	key      []byte
	election *consensus.LeaderEligibility
}

var unavailable = errors.New("required input unavailable")

func rawHex(s string, n int) ([]byte, error) {
	b, err := hex.DecodeString(s)
	if err != nil || len(b) != n || hex.EncodeToString(b) != s {
		return nil, fmt.Errorf("expected %d canonical hex bytes", n)
	}
	return b, nil
}

func loadContext(path, pin string) (*epochCheck, error) {
	if pin == "" || pin == "-" {
		return nil, fmt.Errorf("%w: missing context authority pin", unavailable)
	}
	if _, err := rawHex(pin, sha256.Size); err != nil {
		return nil, fmt.Errorf("%w: malformed authority pin", unavailable)
	}
	data, err := os.ReadFile(path)
	if err != nil {
		return nil, fmt.Errorf("%w: cannot read observation", unavailable)
	}
	digest := sha256.Sum256(data)
	if hex.EncodeToString(digest[:]) != pin {
		return nil, errors.New("context differs from authority pin")
	}
	var ctx Context
	if err := json.Unmarshal(data, &ctx); err != nil {
		return nil, errors.New("malformed context")
	}
	if ctx.Profile != "k0ngo-native-conway-v1" || ctx.NetworkMagic != 731001 ||
		ctx.Era != "Conway" || ctx.Major != 10 || ctx.Minor != 0 || ctx.Snapshot != "Set" {
		return nil, errors.New("unsupported chain, protocol or snapshot")
	}
	if ctx.SystemStartMS <= 0 || ctx.SlotLengthMS == 0 || ctx.SecurityParam == 0 ||
		ctx.EpochLength == 0 || ctx.Epoch < 1 || ctx.Epoch == math.MaxUint64 ||
		ctx.Epoch+1 > math.MaxUint64/ctx.EpochLength ||
		ctx.First != ctx.Epoch*ctx.EpochLength || ctx.End != ctx.First+ctx.EpochLength ||
		ctx.PointSlot < ctx.First || ctx.PointSlot >= ctx.End {
		return nil, errors.New("inconsistent epoch bounds or acquisition point")
	}
	for _, era := range []string{"byron", "shelley", "alonzo", "conway", "dijkstra"} {
		if _, err := rawHex(ctx.Genesis[era], 32); err != nil {
			return nil, errors.New("missing genesis identity")
		}
	}
	for _, hash := range []string{ctx.PointHash, ctx.Observation, ctx.ResetID} {
		if _, err := rawHex(hash, 32); err != nil {
			return nil, errors.New("invalid observation identity")
		}
	}
	if _, err := rawHex(ctx.PoolID, 28); err != nil {
		return nil, errors.New("malformed pool id")
	}
	key, err := rawHex(ctx.KeyHex, vrf.PublicKeySize)
	if err != nil {
		return nil, errors.New("malformed VRF key")
	}
	keyHash := blake2b.Sum256(key)
	if hex.EncodeToString(keyHash[:]) != ctx.KeyHash {
		return nil, errors.New("key differs from effective registration")
	}
	nonce, err := rawHex(ctx.NonceHex, 32)
	if err != nil {
		return nil, errors.New("missing or malformed nonneutral epoch nonce")
	}
	if ctx.PoolStake == 0 || ctx.PoolStake > ctx.TotalStake || len(ctx.Coefficient) != 2 ||
		ctx.Coefficient[0] == 0 || ctx.Coefficient[0] >= ctx.Coefficient[1] {
		return nil, errors.New("invalid active stake or coefficient")
	}
	f := new(big.Rat).SetFrac(new(big.Int).SetUint64(ctx.Coefficient[0]), new(big.Int).SetUint64(ctx.Coefficient[1]))
	election, err := consensus.NewLeaderEligibility(ctx.PoolStake, ctx.TotalStake, f, consensus.ConsensusModeCPraos)
	if err != nil {
		return nil, err
	}
	return &epochCheck{ctx: ctx, pin: digest, key: key, election: election,
		nonce: common.Nonce{Type: common.NonceTypeNonce, Value: [32]byte(nonce)}}, nil
}

func (e *epochCheck) readSeed(path string) ([]byte, error) {
	info, err := os.Stat(path)
	if err != nil || !info.Mode().IsRegular() || info.Mode().Perm()&0077 != 0 {
		return nil, errors.New("local VRF signing key must be an owner-only regular file")
	}
	b, err := os.ReadFile(path)
	if err != nil {
		return nil, errors.New("cannot read VRF key")
	}
	var env struct{ Type, CborHex string }
	if json.Unmarshal(b, &env) != nil || env.Type != "VrfSigningKey_PraosVRF" {
		return nil, errors.New("invalid VRF signing key envelope")
	}
	raw, err := rawHex(env.CborHex, 66)
	if err != nil || raw[0] != 0x58 || raw[1] != 0x40 {
		return nil, errors.New("invalid 64-byte Praos secret key encoding")
	}
	pk, seed, err := vrf.KeyGen(raw[2:34])
	if err != nil || !bytes.Equal(pk, raw[34:]) || !bytes.Equal(pk, e.key) {
		return nil, errors.New("signing key does not match historical VRF key")
	}
	return seed, nil
}

func (e *epochCheck) generate(seed []byte, dst io.Writer) error {
	w := bufio.NewWriter(dst)
	header := append([]byte(magic), e.pin[:]...)
	if _, err := w.Write(header); err != nil {
		return err
	}
	for slot := e.ctx.First; slot < e.ctx.End; slot++ {
		input, err := vrf.MkInputVrfFromNonce(slot, e.nonce)
		if err != nil {
			return err
		}
		proof, _, err := vrf.Prove(seed, input)
		if err != nil {
			return err
		}
		record := binary.BigEndian.AppendUint64(make([]byte, 0, recordSize), slot)
		if _, err := w.Write(append(record, proof...)); err != nil {
			return err
		}
	}
	return w.Flush()
}

type result struct {
	Outcome string   `json:"outcome"`
	Count   uint64   `json:"slotsChecked"`
	Winners []uint64 `json:"eligibleSlots"`
}

func readEvidence(r io.Reader, dst []byte) error {
	_, err := io.ReadFull(r, dst)
	if err == nil {
		return nil
	}
	if errors.Is(err, io.EOF) || errors.Is(err, io.ErrUnexpectedEOF) {
		return errors.New("truncated evidence")
	}
	return fmt.Errorf("%w: evidence read failed", unavailable)
}

func (e *epochCheck) verify(src io.Reader) (result, error) {
	r := bufio.NewReader(src)
	var header [len(magic) + 32]byte
	if err := readEvidence(r, header[:]); err != nil {
		return result{}, err
	}
	if string(header[:len(magic)]) != magic || !bytes.Equal(header[len(magic):], e.pin[:]) {
		return result{}, errors.New("wrong or incomplete evidence header")
	}
	winners := []uint64{}
	var record [recordSize]byte
	for slot := e.ctx.First; slot < e.ctx.End; slot++ {
		if err := readEvidence(r, record[:]); err != nil {
			return result{}, fmt.Errorf("slot %d: %w", slot, err)
		}
		if binary.BigEndian.Uint64(record[:8]) != slot {
			return result{}, fmt.Errorf("missing or out-of-order record at slot %d", slot)
		}
		input, err := vrf.MkInputVrfFromNonce(slot, e.nonce)
		if err != nil {
			return result{}, err
		}
		output, err := vrf.VerifyAndHash(e.key, record[8:], input)
		if err != nil {
			return result{}, fmt.Errorf("invalid proof at slot %d", slot)
		}
		win, err := e.election.CheckVRFOutput(output)
		if err != nil {
			return result{}, err
		}
		if win {
			winners = append(winners, slot)
		}
	}
	switch _, err := r.ReadByte(); err {
	case nil:
		return result{}, errors.New("trailing evidence")
	case io.EOF:
		// All expected records and the complete stream were read.
	default:
		return result{}, fmt.Errorf("%w: cannot establish end of stream", unavailable)
	}
	outcome := "VALID_K_ZERO"
	if len(winners) != 0 {
		outcome = "VALID_K_POSITIVE"
	}
	return result{outcome, e.ctx.EpochLength, winners}, nil
}
