/**
 * Browser stand-in for the Node built-in modules that the vendored loader imports as defaults. Its filesystem
 * resolver never runs in the browser, so the object is empty and any use of it fails.
 */
export default {}
