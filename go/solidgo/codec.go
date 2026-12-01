package solidgo

import (
	"encoding/json"
	"io"
)

// streamCodec encodes /_data frames for the wire. V1 has one codec,
// NDJSON; the interface keeps the handler from depending on it so another
// encoding can be added without touching the stream logic.
type streamCodec interface {
	// contentType is the Content-Type header of a stream in this codec.
	contentType() string
	// writeFrame writes one complete frame to w. It doesn't flush.
	writeFrame(w io.Writer, frame DataStreamFrame) error
}

// ndjsonContentType is the Content-Type of a /_data stream.
const ndjsonContentType = "application/x-ndjson; charset=utf-8"

// ndjsonCodec writes each frame as one line of JSON.
type ndjsonCodec struct{}

func (ndjsonCodec) contentType() string { return ndjsonContentType }

func (ndjsonCodec) writeFrame(w io.Writer, frame DataStreamFrame) error {
	var v any = frame
	if frame.Type == FrameMatch {
		v = matchWire(frame)
	}
	b, err := json.Marshal(v)
	if err != nil {
		return err
	}
	// One Write per frame, so a frame never reaches the client in pieces
	// split by a flush.
	_, err = w.Write(append(b, '\n'))
	return err
}

// matchWireFrame is a match frame as it goes on the wire. DataStreamFrame
// drops an empty params map, but the client's MatchFrame type requires
// params, so a route without params still sends "params":{}.
type matchWireFrame struct {
	Type    FrameType         `json:"type"`
	BuildID string            `json:"buildId"`
	Route   string            `json:"route"`
	Params  map[string]string `json:"params"`
}

func matchWire(f DataStreamFrame) matchWireFrame {
	params := f.Params
	if params == nil {
		params = map[string]string{}
	}
	return matchWireFrame{Type: f.Type, BuildID: f.BuildID, Route: f.Route, Params: params}
}
