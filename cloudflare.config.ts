import { defineWorkerConfig } from "cf/config";

export default defineWorkerConfig({
  name: "workpulse-hrms",
  entrypoint: "./worker/index.js",
  compatibilityDate: "2026-12-05",
  observability: {
    enabled: true,
    logs: {
      enabled: true,
      invocationLogs: true,
    },
    traces: {
      enabled: true,
    },
  },
  assets: {
    directory: "./public",
    binding: "ASSETS",
    notFoundHandling: "single-page-application",
    runWorkerFirst: ["/api/*", "/iclock/*"],
  },
  d1Databases: [
    {
      binding: "DB",
      databaseName: "workpulse-hrms-db",
      databaseId: "8a1cafb2-a4fb-4b56-8809-e2f787419572",
    },
  ],
  vars: {
    HR_DATA_FROM: "2026-11-01",
    HR_HALF_DAY_AFTER: "13:00",
    HR_FORCE_HTTPS: "true",
  },
});
