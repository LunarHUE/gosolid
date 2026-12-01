// Route metadata only this app reads. `meta.peek` on a page sets the
// drawer it opens in. Go passes the key through unread, since webui calls
// app.AllowClientMeta("peek").
export interface PeekMeta {
  readonly width?: "sm" | "md" | "lg";
  readonly title?: string;
}

declare module "@lunarhue/solidgo" {
  interface AppMeta {
    peek?: PeekMeta;
  }
}
