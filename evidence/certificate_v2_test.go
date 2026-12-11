package main

import (
	"crypto/ed25519"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"os"
	"testing"
)

func TestProfileCertificates(t *testing.T) {
	var v struct {
		Profiles []struct {
			Manifest struct {
				Deployment   json.RawMessage
				DeploymentID string
			}
			DeploymentCBOR string
			Cases          []eventVector
		}
		MutationsOfZero          map[string]json.RawMessage
		LocalSignatureOnPublicV2 string
	}
	raw, err := os.ReadFile("../protocol/v2/vectors.json")
	if err != nil {
		t.Fatal(err)
	}
	if err := json.Unmarshal(raw, &v); err != nil {
		t.Fatal(err)
	}
	if len(v.Profiles) != 2 {
		t.Fatal("expected both profiles")
	}
	for i, p := range v.Profiles {
		var d deploymentV2
		if err := strictJSON(p.Manifest.Deployment, &d); err != nil {
			t.Fatal(err)
		}
		b, err := d.data()
		if err != nil || hex.EncodeToString(b) != p.DeploymentCBOR {
			t.Fatal("deployment wire mismatch", err)
		}
		sum := sha256.Sum256(append([]byte("K0NGO/DEPLOY/2"), b...))
		if hex.EncodeToString(sum[:]) != p.Manifest.DeploymentID || i+1 != int(d.Profile) || len(p.Cases) != 2 {
			t.Fatal("wrong profile, domain or number of results")
		}
		for _, c := range p.Cases {
			var e EventV2
			if err := strictJSON(c.Event, &e); err != nil {
				t.Fatal(err)
			}
			msg, err := e.SigningBytes()
			key, keyErr := rawHex(d.AttestorKey, 32)
			sig, sigErr := rawHex(c.Signature, 64)
			if err != nil || keyErr != nil || sigErr != nil || hex.EncodeToString(msg) != c.Message ||
				e.Profile != d.Profile || e.DeploymentID != p.Manifest.DeploymentID ||
				e.AttestorKey != d.AttestorKey || e.Settlement != d.Settlement || e.CoveredReset != d.Reset ||
				!ed25519.Verify(key, msg, sig) || (*e.Result == 0) != c.QualifiesZero {
				t.Fatal("wrong v2 bytes, binding, signature or classification", err)
			}
			pool := map[string]string{"zero": "small", "positive": "large"}[c.Name]
			for file, digest := range map[string]string{"context.json": e.ContextDigest, "proofs.slots": e.EvidenceDigest} {
				native, err := os.ReadFile("fixture/financial/" + pool + "/" + file)
				sum := sha256.Sum256(native)
				if err != nil || hex.EncodeToString(sum[:]) != digest {
					t.Fatal("historical evidence digest mismatch")
				}
			}
			if c.QualifiesZero {
				if i == 1 {
					foreign, err := rawHex(v.LocalSignatureOnPublicV2, 64)
					if err != nil || ed25519.Verify(key, msg, foreign) {
						t.Fatal("local authority accepted as public")
					}
				}
				for field, value := range v.MutationsOfZero {
					var doc map[string]json.RawMessage
					if err := json.Unmarshal(c.Event, &doc); err != nil {
						t.Fatal(err)
					}
					mutatedSig := c.Signature
					if field == "signature" {
						if err := json.Unmarshal(value, &mutatedSig); err != nil {
							t.Fatal(err)
						}
					} else {
						doc[field] = value
					}
					changed, err := json.Marshal(doc)
					if err != nil {
						t.Fatal(err)
					}
					var altered EventV2
					if err := strictJSON(changed, &altered); err != nil {
						continue
					}
					w, err := altered.SigningBytes()
					s, sigErr := rawHex(mutatedSig, 64)
					if err == nil && sigErr == nil && ed25519.Verify(key, w, s) {
						t.Fatal("accepted change to", field)
					}
				}
			}
		}
	}
}
