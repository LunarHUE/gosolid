package solidgo

import (
	"errors"
	"slices"
	"strconv"
	"strings"
	"testing"
)

func TestParseSkip(t *testing.T) {
	for _, tc := range []struct {
		raw     string
		layouts int
		want    []bool
	}{
		{"", 3, nil},
		{"0", 0, nil},
		{"0,2", 3, []bool{true, false, true}},
		{"1,1,1", 2, []bool{false, true}},
		{"5,0", 2, []bool{true, false}},
		{"9223372036854775807", 2, nil},
	} {
		got, err := parseSkip(tc.raw, tc.layouts)
		if err != nil || !slices.Equal(got, tc.want) {
			t.Errorf("parseSkip(%q, %d) = %v, %v; want %v", tc.raw, tc.layouts, got, err, tc.want)
		}
	}
	for _, raw := range []string{",", "0,", "-1", "01", "+1", " 1", "1e3", "9223372036854775808", "x"} {
		if _, err := parseSkip(raw, 3); !errors.Is(err, ErrBadPath) {
			t.Errorf("parseSkip(%q) = %v, want ErrBadPath", raw, err)
		}
	}
}

// A skip list as long as the URL allows, every level distinct, still
// yields one flag per layout of the route.
func TestParseSkipBounded(t *testing.T) {
	var parts []string
	for i := 0; len(strings.Join(parts, ",")) < 8<<10; i++ {
		parts = append(parts, strconv.Itoa(i))
	}
	got, err := parseSkip(strings.Join(parts, ","), 2)
	if err != nil || !slices.Equal(got, []bool{true, true}) {
		t.Fatalf("parseSkip = %v, %v", got, err)
	}
}
