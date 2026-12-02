import type { JSX } from "@solidjs/web";

export interface CardProps {
  readonly title: string;
  readonly children?: JSX.Element;
}

/** A titled box. Shared by every app in apps/. */
export function Card(props: CardProps) {
  return (
    <div>
      <h2>{props.title}</h2>
      {props.children}
    </div>
  );
}
