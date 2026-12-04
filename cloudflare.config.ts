import { defineWorkerConfig } from "cf/config";

export default defineWorkerConfig({
  name: "workpulse-hrms",
  entrypoint: "./cloudflare/worker.py",
  compatibilityDate: "2026-12-04",
  compatibilityFlags: ["python_workers", "disable_python_external_sdk"],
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
    directory: "./cloudflare/public",
    runWorkerFirst: ["/api/*", "/health", "/docs", "/openapi.json"],
  },
  d1Databases: [
    {
      binding: "DB",
      databaseName: "workpulse-hrms-db",
      databaseId: "8a1cafb2-a4fb-4b56-8809-e2f787419572",
    },
  ],
});
