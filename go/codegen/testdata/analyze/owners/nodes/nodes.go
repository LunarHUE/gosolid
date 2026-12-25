// Package nodes has generic types that contain each other.
package nodes

type Node[T any] struct {
	Val T       `json:"val"`
	Kid *Kid[T] `json:"kid"`
}

type Kid[T any] struct {
	Parent *Node[T] `json:"parent"`
}

type Fa struct {
	A string `json:"a"`
}

type Fb struct {
	B string `json:"b"`
}
