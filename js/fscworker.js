// Background worker: half-map FSC from local files. Nothing is sent anywhere; the files are
// read from disk with File.slice and the results are posted back to the page.
import { halfmapFsc, maskSearch } from "./fsccompute.js?v=339a8745aa";

self.onmessage = async ({ data }) => {
  const post = (m) => self.postMessage(m);
  try {
    const result = data.search ? await maskSearch(data, data.search, post) : await halfmapFsc(data, post);
    post({ type: "done", result });
  } catch (err) {
    post({ type: "error", text: err.message || String(err) });
  }
};
