package main

import (
	"math/big"
	"testing"

	"github.com/blinklabs-io/gouroboros/consensus"
)

// Calculated independently from checkLeaderNatValue and its pinned E34
// logarithm and Taylor bounds. These are uint256 naturals after the 'L' hash.
func TestNativeIntegerBoundary(t *testing.T) {
	for _, test := range []struct {
		stake       uint64
		firstLosing string
	}{
		{1, "000e9f4f555a7f0a7179da072ea92f3bc499098163b093c9aa59c80ec8bf7dab"},
		{999, "33277fe23ee453424a9a29cabdb30ecc54b4ab92a4ee977fec9e9447adb2e471"},
	} {
		e, err := consensus.NewLeaderEligibility(test.stake, 1000, big.NewRat(1, 5), consensus.ConsensusModeCPraos)
		if err != nil {
			t.Fatal(err)
		}
		firstLosing, ok := new(big.Int).SetString(test.firstLosing, 16)
		if !ok {
			t.Fatal("invalid vector")
		}
		for _, offset := range []int64{-1, 0, 1} {
			n := new(big.Int).Add(firstLosing, big.NewInt(offset))
			win, err := e.CheckCertifiedNatural(n)
			if err != nil || win != (offset == -1) {
				t.Fatalf("stake %d, offset %d: win=%t error=%v", test.stake, offset, win, err)
			}
		}
	}
}

// Consecutive certified naturals from the retained Haskell oracle table at
// jormanager fb09aa59, node-vectors.tsv rows 282-283 (ledger-core 1.21.0.0).
func TestPublishedThresholdNeighbors(t *testing.T) {
	e, err := consensus.NewLeaderEligibility(1, 3, big.NewRat(1, 20), consensus.ConsensusModeCPraos)
	if err != nil {
		t.Fatal(err)
	}
	for value, want := range map[string]bool{
		"1962956998846591905535085628410160294139768371758753777856225283307809972526": true,
		"1962956998846591905535085628410160294139768371758753777856225283307809972527": false,
	} {
		n, ok := new(big.Int).SetString(value, 10)
		if !ok {
			t.Fatal("invalid vector")
		}
		win, err := e.CheckCertifiedNatural(n)
		if err != nil || win != want {
			t.Fatalf("natural %s: win=%t err=%v", value, win, err)
		}
	}
}
