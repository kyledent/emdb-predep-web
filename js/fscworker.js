// Background worker: half-map FSC from local files. Nothing is sent anywhere; the files are
// read from disk with File.slice and the results are posted back to the page.
import { halfmapFsc } from "./fsccompute.js?v=5aacf0107b";

self.onmessage = async ({ data }) => {
  const post = (m) => self.postMessage(m);
  try {
    post({ type: "done", result: await halfmapFsc(data, post) });
  } catch (err) {
    post({ type: "error", text: err.message || String(err) });
  }
};
