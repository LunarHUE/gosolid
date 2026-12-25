// Package models has a type whose input and output shapes differ.
package models

// Level only has a method to encode it.
type Level int

func (Level) MarshalText() ([]byte, error) { return []byte("low"), nil }

type Filter struct {
	Level Level `json:"level"`
}
