---
"@lunarhue/gosolid-vite": patch
---

The dev proxy no longer leaves the client hanging when Go cuts a response off partway. The client's request now fails at once, as it does in production. Event streams and long polls that stay quiet for more than 30 seconds stay open: the 30-second limit now covers only the wait for response headers.
