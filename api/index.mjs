import worker from "../src/worker.mjs";

export const config = {
  runtime: "edge",
};

export default {
  async fetch(request) {
    const env = typeof process !== "undefined" && process.env ? process.env : {};
    return worker.fetch(request, env);
  },
};
