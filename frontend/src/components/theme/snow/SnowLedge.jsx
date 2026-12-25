import { lazy } from "react";
import Optional from "../Optional";
import { useSnow } from "./snowStore";

const SnowPile = lazy(() => import("./SnowPile"));

// Goes inside a box that has position: relative. While the snow effect runs,
// snow settles on the box's top edge; otherwise this is empty.
export default function SnowLedge() {
  const amount = useSnow();
  return amount && <Optional><SnowPile amount={amount} /></Optional>;
}
