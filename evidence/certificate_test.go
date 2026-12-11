package main

import (
	"crypto/ed25519"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"os"
	"testing"
)

type eventVector struct {
	Name          string          `json:"name"`
	Event         json.RawMessage `json:"event"`
	Message       string          `json:"messageHex"`
	Signature     string          `json:"signature"`
	QualifiesZero bool            `json:"qualifiesZero"`
}

func TestEventWireV1(t *testing.T) {
	wire, err := os.ReadFile("../protocol/v1/vectors.json")
	if err != nil {
		t.Fatal(err)
	}
	var vectors struct {
		Cases           []eventVector
		MutationsOfZero []struct {
			Name, Field string
			Value       json.RawMessage
		}
	}
	if err := json.Unmarshal(wire, &vectors); err != nil {
		t.Fatal(err)
	}
	if len(vectors.Cases) != 2 || len(vectors.MutationsOfZero) == 0 {
		t.Fatal("missing vectors")
	}
	for _, v := range vectors.Cases {
		t.Run(v.Name, func(t *testing.T) {
			var e EventV1
			if err := json.Unmarshal(v.Event, &e); err != nil {
				t.Fatal(err)
			}
			msg, err := e.SigningBytes()
			if err != nil || hex.EncodeToString(msg) != v.Message {
				t.Fatalf("canonical bytes differ: %v", err)
			}
			key, err := rawHex(e.AttestorKey, ed25519.PublicKeySize)
			if err != nil {
				t.Fatal(err)
			}
			sig, err := rawHex(v.Signature, ed25519.SignatureSize)
			if err != nil || !ed25519.Verify(key, msg, sig) || (*e.Result == 0) != v.QualifiesZero {
				t.Fatal("wrong Ed25519 or classification")
			}
			// The wire test accounts for each native digest. These historical
			// bundles have no real prospective entropy witness.
			pool := map[string]string{"zero": "small", "positive": "large"}[v.Name]
			for ext, want := range map[string]string{"json": e.ContextDigest, "slots": e.EvidenceDigest} {
				b, err := os.ReadFile("fixture/" + pool + "." + ext)
				if err != nil {
					t.Fatal(err)
				}
				d := sha256.Sum256(b)
				if hex.EncodeToString(d[:]) != want {
					t.Fatalf("%s digest disagrees with Gate R", ext)
				}
			}
			var ctx Context
			b, err := os.ReadFile("fixture/" + pool + ".json")
			if err != nil {
				t.Fatal(err)
			}
			if err := json.Unmarshal(b, &ctx); err != nil {
				t.Fatal(err)
			}
			if ctx.PoolID != e.Pool || ctx.KeyHash != e.VRFKeyHash || ctx.ResetID != e.CoveredReset ||
				ctx.First != e.First || ctx.End != e.End || ctx.Epoch != e.Epoch {
				t.Fatal("wire event differs from native historical context")
			}
		})
	}
	zero := vectors.Cases[0]
	var original EventV1
	if err := json.Unmarshal(zero.Event, &original); err != nil {
		t.Fatal(err)
	}
	key, err := rawHex(original.AttestorKey, ed25519.PublicKeySize)
	if err != nil {
		t.Fatal(err)
	}
	for _, mutation := range vectors.MutationsOfZero {
		t.Run(mutation.Name, func(t *testing.T) {
			var fields map[string]json.RawMessage
			if err := json.Unmarshal(zero.Event, &fields); err != nil {
				t.Fatal(err)
			}
			signature := zero.Signature
			if mutation.Field == "signature" {
				if err := json.Unmarshal(mutation.Value, &signature); err != nil {
					t.Fatal(err)
				}
			} else {
				if _, exists := fields[mutation.Field]; !exists {
					t.Fatal("unknown mutation")
				}
				fields[mutation.Field] = mutation.Value
			}
			changed, err := json.Marshal(fields)
			if err != nil {
				t.Fatal(err)
			}
			var e EventV1
			if err := json.Unmarshal(changed, &e); err != nil {
				t.Fatal(err)
			}
			msg, msgErr := e.SigningBytes()
			sig, sigErr := rawHex(signature, ed25519.SignatureSize)
			if msgErr == nil && sigErr == nil && ed25519.Verify(key, msg, sig) {
				t.Fatal("alteration retained a valid signature")
			}
		})
	}
	original.Result = nil
	if b, err := original.SigningBytes(); err == nil || b != nil {
		t.Fatal("missing result became a signed fact")
	}
}
