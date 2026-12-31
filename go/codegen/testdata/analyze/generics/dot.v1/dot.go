// Package dot has a dot in its path, which the compiler escapes.
package dot

type User struct {
	Dot string `json:"dot"`
}
