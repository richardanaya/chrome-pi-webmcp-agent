// Safe no-op stub for Node-only modules guarded by runtime environment checks in browser bundles.
export default {};
export const readFileSync = () => {
  throw new Error("Filesystem access is disabled in Chrome extension sandbox");
};
export const existsSync = () => false;
export const promises = {};
export const join = (...parts) => parts.join("/");
export const resolve = (...parts) => parts.join("/");
export const homedir = () => "";
export const platform = () => "browser";
export const release = () => "";
export const arch = () => "wasm";
export const cpus = () => [];
export const randomBytes = (n) => {
  const arr = new Uint8Array(n);
  globalThis.crypto.getRandomValues(arr);
  return arr;
};
export const createHash = () => ({
  update() {
    return this;
  },
  digest() {
    return "";
  },
});
export const Agent = class {};
export const HttpsProxyAgent = class {};
export const HttpProxyAgent = class {};
export const ProxyAgent = class {};
export const setGlobalDispatcher = () => {};
export const fetch = globalThis.fetch?.bind(globalThis);
