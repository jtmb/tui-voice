import { pathToFileURL } from "node:url"
import * as baseline from "./orb_baseline.mjs"

const path = process.env.VOICE_CLOUD_MODULE
export const {cloudMotion, installCloud} = path
  ? await import(pathToFileURL(path).href)
  : baseline
console.log(path ? "Rust cloud WASM" : "Pre-Rust cloud reference only")
