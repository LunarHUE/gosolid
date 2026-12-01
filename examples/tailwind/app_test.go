package main

import (
	"slices"
	"testing"
)

func TestFilterItems(t *testing.T) {
	tests := []struct {
		in   ListInput
		want []string
	}{
		{ListInput{}, []string{"atlas", "beacon", "cinder", "delta", "ember", "fjord", "granite", "harbor"}},
		{ListInput{Status: "all"}, []string{"atlas", "beacon", "cinder", "delta", "ember", "fjord", "granite", "harbor"}},
		{ListInput{Status: "paused"}, []string{"cinder", "granite"}},
		{ListInput{Q: "SEARCH"}, []string{"fjord"}},
		{ListInput{Q: "ada", Status: "active"}, []string{"atlas"}},
		{ListInput{Q: "nothing matches"}, nil},
	}
	for _, tt := range tests {
		var got []string
		for _, it := range filterItems(tt.in) {
			got = append(got, it.ID)
		}
		if !slices.Equal(got, tt.want) {
			t.Errorf("filterItems(%+v) = %v, want %v", tt.in, got, tt.want)
		}
	}
}
