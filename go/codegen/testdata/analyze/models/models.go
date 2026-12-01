// Package models holds types the app fixture imports, to test that the
// analyzer reads doc comments from other packages.
package models

// Viewer is the signed-in user.
type Viewer struct {
	// Email is the viewer's login.
	Email string `json:"email"`
}
