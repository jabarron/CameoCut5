import { defineConfig } from "vite";

// Served from GitHub Pages under the repo's name (e.g. https://<user>.github.io/<repo>/). A relative
// base makes the built asset URLs work under any repo name, so a fork doesn't have to edit this.
export default defineConfig({
  base: "./",
  // So the tests can load their .studio3 fixture as bytes (an `?inline` import).
  assetsInclude: ["**/*.studio3"],
});
