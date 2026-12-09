import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { defineConfig } from "vite";

const projectRoot = fileURLToPath(new URL(".", import.meta.url));

export default defineConfig({
  build: {
    rollupOptions: {
      input: {
        home: resolve(projectRoot, "index.html"),
        activities: resolve(projectRoot, "pages/activities.html"),
        activity: resolve(projectRoot, "pages/activity.html"),
        login: resolve(projectRoot, "pages/login.html"),
        dashboard: resolve(projectRoot, "pages/dashboard.html"),
        settings: resolve(projectRoot, "pages/settings.html"),
      },
    },
  },
});
